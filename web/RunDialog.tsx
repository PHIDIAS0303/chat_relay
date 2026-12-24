import {useContext, useState} from "react";
import {InstanceSendRconRequest} from "@clusterio/lib";
import {ControlContext} from "@clusterio/web_ui";
import {Input, InputNumber, Modal, Select, Typography} from "antd";
import {commandLine, usageOf, type CommandValues, type DiscordCommand} from "../lib/discordCommands.js";
import {problemOf, type CommandServer} from "./useCommands.js";

function lineOrUsage(command: DiscordCommand, values: CommandValues) {
	try { return commandLine(command, values); } catch { return usageOf(command); }
}

interface Reply {
	name: string;
	text: string;
	failed: boolean;
}

const placeholders = {player: "Player name", text: "One word", number: "Whole number"};

/** The dashboard sends RCON directly, even for a command that is off in Discord. */
export function RunDialog({name, command, servers, onClose}: {
	name: string, command: DiscordCommand, servers: readonly CommandServer[], onClose(): void,
}) {
	const control = useContext(ControlContext);
	const [server, setServer] = useState<number | "all" | undefined>(servers.find(item => item.running)?.id);
	const [values, setValues] = useState<CommandValues>({});
	const [replies, setReplies] = useState<Reply[]>([]);
	const [problem, setProblem] = useState("");
	const [running, setRunning] = useState(false);
	const reset = () => { setProblem(""); setReplies([]); };
	const fill = (parameter: string, value: unknown) => { reset(); setValues({...values, [parameter]: value}); };
	const offerAll = command.allServers && command.servers.length > 1;
	const allRunning = command.servers.length === servers.length && servers.every(item => item.running);
	const targets = servers.filter(item => item.running && (server === "all" || item.id === server));
	const ready = targets.length > 0 && (server !== "all" || (offerAll && allRunning));
	const run = async () => {
		if (running || !ready) { return; }
		reset();
		let line: string;
		try { line = commandLine(command, values); } catch (err) { setProblem(problemOf(err)); return; }
		setRunning(true);
		const results = await Promise.all(targets.map(async instance => {
			try {
				const reply = await control.sendTo({instanceId: instance.id}, new InstanceSendRconRequest(line));
				return {name: instance.name, text: reply.trim() || "Done. The game sent no reply.", failed: false};
			} catch (err) {
				const text = `No reply, so the command may or may not have run. ${problemOf(err)}`;
				return {name: instance.name, text, failed: true};
			}
		}));
		setReplies(results);
		setRunning(false);
	};
	return <Modal open title={`Run /${name}`} width={484} okText="Run now" cancelText="Close" onCancel={onClose}
		okButtonProps={{loading: running, disabled: !ready}} onOk={run}>
		<div className="cr-command-form">
			<div className="cr-field">
				<b>Instance</b>
				<Select aria-label="Instance" virtual={false} value={server} disabled={running}
					onChange={next => { reset(); setServer(next); }} placeholder="No instance is running"
					options={[
						...servers.map(({id, name: label, running: up}) => (
							{value: id, label: up ? label : `${label} (not running)`, disabled: !up}
						)),
						...offerAll ? [{value: "all", label: "All servers", disabled: !allRunning}] : [],
					]} />
			</div>
			{command.parameters.map(({name: key, type, description}, row) => (
				<div key={key} className="cr-field">
					<b>{key}</b>
					{type === "number"
						? <InputNumber aria-label={key} disabled={running} autoFocus={!row}
							placeholder={placeholders[type]}
							onChange={number => fill(key, number)} />
						: <Input aria-label={key} disabled={running} autoFocus={!row}
							placeholder={placeholders[type]}
							onChange={event => fill(key, event.target.value)} />}
					{description && <span className="cr-muted">{description}</span>}
				</div>
			))}
			<div><b>Factorio RCON command</b><pre>{lineOrUsage(command, values)}</pre></div>
			<span className="cr-muted">This runs directly in the game
				{!command.enabled && ", even while off in Discord"}.
				Discord permissions aren’t checked.</span>
			{problem && <Typography.Text type="danger" role="alert">{problem}</Typography.Text>}
			{replies.length > 0 && <div role="status" aria-label="Reply">
				{replies.map((reply, index) => <div key={index}>
					<b>Game reply · {reply.name}</b>
					{reply.failed ? <div role="alert" className="cr-gone">{reply.text}</div> : <pre>{reply.text}</pre>}
				</div>)}
			</div>}
		</div>
	</Modal>;
}
