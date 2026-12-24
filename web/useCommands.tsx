import {useCallback, useContext, useEffect, useState} from "react";
import {ControlContext} from "@clusterio/web_ui";
import {Modal, Typography} from "antd";
import {DiscordCommandsRequest, SaveDiscordCommandRequest} from "../lib/commandMessages.js";
import {readCommand, type Commands, type DiscordCommand} from "../lib/discordCommands.js";
import {mergeCommand} from "./mergeCommand.js";
import {CommandConflict} from "./CommandConflict.js";

export interface CommandServer {
	readonly id: number;
	readonly name: string;
	readonly running: boolean;
}

export const problemOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

interface Question {
	title: string;
	body: React.ReactNode;
	accept: string;
	cancel?: string;
}

function useDecision(active: boolean) {
	const [question, setQuestion] = useState<Question & {answer(ok: boolean): void}>();
	const ask = (options: Question) => new Promise<boolean>(resolve => {
		setQuestion({...options, answer(ok) { setQuestion(undefined); resolve(ok); }});
	});
	useEffect(() => {
		if (!active) { question?.answer(false); }
	}, [active, question]);
	const confirmation = <Modal open={Boolean(question)} title={question?.title} width={484}
		okText={question?.accept} cancelText={question?.cancel ?? "Cancel"}
		okButtonProps={{danger: true}}
		onOk={() => question?.answer(true)} onCancel={() => question?.answer(false)}>
		{question?.body}
	</Modal>;
	return {ask, confirmation, asking: Boolean(question)};
}

function validate(name: string, command: DiscordCommand) {
	if (!command.description.trim()) { throw new Error("Describe what people can do with this command."); }
	if (!command.servers.length) { throw new Error("Select at least one instance."); }
	if (!command.guild) { throw new Error("Choose a Discord server in Edit access."); }
	readCommand(name, command);
}

/** Every write, including a switch or access change, goes through the same conflict check. */
export function useCommands(servers: readonly CommandServer[], active: boolean) {
	const control = useContext(ControlContext);
	const [commands, setCommands] = useState<Commands>();
	const [loadingError, setLoadingError] = useState("");
	const [problem, setProblem] = useState("");
	const [conflict, setConflict] = useState<React.ReactNode>();
	const [note, setNote] = useState("");
	const [saving, setSaving] = useState(false);
	const decision = useDecision(active);
	const load = useCallback(async () => {
		try {
			const stored = await control.send(new DiscordCommandsRequest());
			setCommands(stored);
			setLoadingError("");
			return stored;
		} catch (err) {
			setLoadingError(problemOf(err));
			return undefined;
		}
	}, [control]);
	useEffect(() => { void load(); }, [load]);
	const clear = () => { setProblem(""); setNote(""); setConflict(undefined); };
	const save = async (name: string, next: DiscordCommand | null, expected: DiscordCommand | null,
		guildName: string, recovery?: {
			draft: DiscordCommand, update(stored: DiscordCommand | null, merged: DiscordCommand): void,
		},
	) => {
		if (saving) { return false; }
		clear();
		try {
			if (next) { validate(name, next); }
			if (!expected && commands && Object.hasOwn(commands, name)) {
				throw new Error(`/${name} exists already. Edit that one instead.`);
			}
		} catch (err) {
			setProblem(problemOf(err));
			return false;
		}
		setSaving(true);
		try {
			const send = (replace: boolean) => (
				control.send(new SaveDiscordCommandRequest(name, next, expected, replace))
			);
			let result = await send(false);
			if (!result.saved && next && await decision.ask({
				title: `Replace /${name}?`, accept: "Replace and save", cancel: "Go back",
				body: <div className="cr-command-form">
					<div>Another tool already uses this name for the bot on the Discord server <b>{guildName}</b>.</div>
					<div><small>Existing command</small><div>{result.taken}</div></div>
					<div><small>Your command</small><div>{next.description}</div></div>
					<Typography.Text type="warning">
						Nothing has been saved. Replacing the existing command removes it from Discord.
					</Typography.Text>
				</div>,
			})) { result = await send(true); }
			if (!result.saved) { return false; }
			setNote(result.note ?? "");
			// Keep a successful write visible even if the follow-up read fails.
			setCommands(previous => {
				if (next) { return {...previous, [name]: next}; }
				const updated = {...previous};
				delete updated[name];
				return updated;
			});
			await load();
			return true;
		} catch (err) {
			// Even a timeout can hide a concurrent change. Only advance the comparison after reviewing the read.
			const latest = await load();
			if (!latest || !expected) { setProblem(problemOf(err)); return false; }
			if (!Object.hasOwn(latest, name)) {
				setConflict(`Somebody deleted /${name}.${recovery ? " Save to add it again." : ""}`);
				if (recovery) { recovery.update(null, recovery.draft); }
				return false;
			}
			const stored = latest[name];
			const result = mergeCommand(expected, recovery?.draft ?? expected, stored);
			if (result.changed.length) {
				setConflict(<CommandConflict {...result} stored={stored} servers={servers} />);
				recovery?.update(stored, result.command);
			} else { setProblem(problemOf(err)); }
			return false;
		} finally { setSaving(false); }
	};
	return {
		commands, loadingError, problem: conflict ?? problem, note, saving, load, save, clear, ...decision,
		typed: () => setProblem(""),
	};
}
