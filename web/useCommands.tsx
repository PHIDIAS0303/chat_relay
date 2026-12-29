import {useCallback, useContext, useEffect, useState} from "react";
import {ValidationError} from "@clusterio/lib";
import {ControlContext} from "@clusterio/web_ui";
import {DiscordCommandsRequest, SaveDiscordCommandRequest, type Replace} from "../lib/commandMessages.js";
import {InvalidValue, readCommand, type Commands, type DiscordCommand} from "../lib/discordCommands.js";
import {stackOf} from "../lib/diagnostics.js";
import type {Question} from "./CommandQuestion.js";
import {useLogger} from "./LoggerContext.js";

export interface CommandServer {
	readonly id: number;
	readonly name: string;
	readonly running: boolean;
}

export function explain(logger: ReturnType<typeof useLogger>, err: unknown, message: string) {
	if (err instanceof InvalidValue || err instanceof ValidationError) { return err.message; }
	logger.error(`[Chat Relay] ${message}\n${stackOf(err)}`);
	return message;
}

export type Result =
	| {kind: "saved", note: string | null}
	| {kind: "conflict", stored: DiscordCommand | null, error?: string}
	| {kind: "error", error: string}
	| {kind: "cancelled"};

type Change = {name: string, draft: DiscordCommand | null, stored: DiscordCommand | null};

export function existing(commands: Commands, name: string) {
	return Object.hasOwn(commands, name) ? commands[name] : null;
}

function validate(name: string, command: DiscordCommand) {
	if (!command.description.trim()) { throw new InvalidValue("Describe what people can do with this command."); }
	if (!command.servers.length) { throw new InvalidValue("Select at least one instance."); }
	if (!command.guild) { throw new InvalidValue("Choose a Discord server in Edit access."); }
	readCommand(name, command);
}

export function useCommands(active: boolean) {
	const control = useContext(ControlContext);
	const logger = useLogger();
	const [commands, setCommands] = useState<Commands>();
	const [loadingError, setLoadingError] = useState("");
	const [saving, setSaving] = useState(false);
	const [question, setQuestion] = useState<Question & {answer(ok: boolean): void}>();
	const ask = (options: Question) => new Promise<boolean>(resolve => {
		setQuestion({...options, answer(ok) { setQuestion(undefined); resolve(ok); }});
	});
	useEffect(() => { if (!active) { question?.answer(false); } }, [active, question]);
	const load = useCallback(async () => {
		try {
			const stored = await control.send(new DiscordCommandsRequest());
			setCommands(stored);
			setLoadingError("");
			return stored;
		} catch (err) {
			setLoadingError(explain(logger, err, "Couldn't read the commands."));
			return undefined;
		}
	}, [control, logger]);
	useEffect(() => { void load(); }, [load]);

	const update = (name: string, command: DiscordCommand | null) => setCommands(previous => {
		const next = {...previous};
		if (command) { return {...next, [name]: command}; }
		delete next[name];
		return next;
	});
	const save = async ({name, draft, stored}: Change): Promise<Result> => {
		if (saving) { return {kind: "cancelled"}; }
		try {
			if (draft) { validate(name, draft); }
		} catch (err) { return {kind: "error", error: explain(logger, err, "Couldn't check the command. Try again.")}; }
		setSaving(true);
		try {
			const send = (replace: Replace) => (
				control.send(new SaveDiscordCommandRequest(name, draft, stored, replace))
			);
			let result = await send(false);
			if (!result.saved && "taken" in result && draft) {
				if (!await ask({kind: "replace", name, draft, taken: result.taken})) { return {kind: "cancelled"}; }
				result = await send({session: result.session, taken: result.taken, identity: result.identity});
			}
			if (result.saved) {
				update(name, draft);
				await load();
				return {kind: "saved", note: result.note};
			}
			if ("stored" in result) {
				update(name, result.stored);
				return {kind: "conflict", stored: result.stored, error: result.note};
			}
			return {kind: "error", error: "The Discord listing changed again. Check it before trying again."};
		} catch (err) {
			const error = explain(logger, err, "Couldn't save the command. Check the controller log and try again.");
			// A real failure and a concurrent change can happen together.
			const latest = await load();
			if (!latest) { return {kind: "error", error}; }
			const current = existing(latest, name);
			if (JSON.stringify(current) === JSON.stringify(stored)) { return {kind: "error", error}; }
			return {kind: "conflict", stored: current, error};
		} finally { setSaving(false); }
	};
	return {commands, loadingError, load, saving, save, ask, question};
}
