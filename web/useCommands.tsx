import {useCallback, useContext, useEffect, useState} from "react";
import {ControlContext} from "@clusterio/web_ui";
import {Modal, Typography} from "antd";
import {DiscordCommandsRequest, SaveDiscordCommandRequest} from "../lib/commandMessages.js";
import {readCommand, type Commands, type DiscordCommand} from "../lib/discordCommands.js";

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

function useDecision() {
	const [question, setQuestion] = useState<Question & {answer(ok: boolean): void}>();
	const ask = (options: Question) => new Promise<boolean>(resolve => {
		setQuestion({...options, answer(ok) { setQuestion(undefined); resolve(ok); }});
	});
	const confirmation = question && <Modal open title={question.title} width={484}
		okText={question.accept} cancelText={question.cancel ?? "Cancel"}
		okButtonProps={{danger: true}} cancelButtonProps={{autoFocus: true}}
		onOk={() => question.answer(true)} onCancel={() => question.answer(false)}>
		{question.body}
	</Modal>;
	return {ask, confirmation};
}

function validate(name: string, command: DiscordCommand) {
	if (!command.description.trim()) { throw new Error("Describe what people can do with this command."); }
	if (!command.servers.length) { throw new Error("Select at least one instance."); }
	if (!command.guild) { throw new Error("Choose a Discord server in Edit access."); }
	readCommand(name, command);
}

/** Every write, including a switch or access change, goes through the same conflict check. */
export function useCommands() {
	const control = useContext(ControlContext);
	const [commands, setCommands] = useState<Commands>();
	const [loadingError, setLoadingError] = useState("");
	const [problem, setProblem] = useState("");
	const [note, setNote] = useState("");
	const [saving, setSaving] = useState(false);
	const {ask, confirmation} = useDecision();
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
	const clear = () => { setProblem(""); setNote(""); };
	const save = async (name: string, next: DiscordCommand | null, expected: DiscordCommand | null,
		guildName: string, retry?: (latest: DiscordCommand) => void,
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
			if (!result.saved && next && await ask({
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
			setProblem(problemOf(err));
			// A second, explicit Save can replace the version we learned about after a refusal.
			const latest = await load();
			if (expected && latest && Object.hasOwn(latest, name)) { retry?.(latest[name]); }
			return false;
		} finally { setSaving(false); }
	};
	return {commands, loadingError, problem, note, saving, load, save, clear, ask, confirmation};
}
