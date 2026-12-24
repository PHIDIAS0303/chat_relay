import {useContext, useRef, useState} from "react";
import {InstanceSendRconRequest} from "@clusterio/lib";
import {ControlContext} from "@clusterio/web_ui";
import {Input, InputNumber, Modal, Select, Typography} from "antd";
import {commandLine, InvalidValue, usageOf, type CommandValues, type DiscordCommand} from "../lib/discordCommands.js";
import {problemOf, type CommandServer} from "./useCommands.js";

function lineOrUsage(command: DiscordCommand, values: CommandValues) {
	try { return commandLine(command, values); } catch { return usageOf(command); }
}

const placeholders = {player: "Player name", text: "One word", number: "Whole number"};

/** The dashboard sends one RCON request, even for a command that is off in Discord. */
export function RunDialog({open, name, command, servers, onClose}: {
	open: boolean, name: string, command: DiscordCommand, servers: readonly CommandServer[], onClose(): void,
}) {
	const control = useContext(ControlContext);
	const fields = useRef<HTMLDivElement>(null);
	const [server, setServer] = useState<number>();
	const [values, setValues] = useState<CommandValues>({});
	const [reply, setReply] = useState("");
	const [problem, setProblem] = useState("");
	const [running, setRunning] = useState(false);
	const reset = () => { setProblem(""); setReply(""); };
	const fill = (parameter: string, value: unknown) => { reset(); setValues({...values, [parameter]: value}); };
	const id = server ?? servers.find(item => item.running)?.id;
	const target = servers.find(item => item.id === id && item.running);
	const run = async () => {
		if (running || !target) { return; }
		reset();
		setRunning(true);
		try {
			const request = new InstanceSendRconRequest(commandLine(command, values));
			const answer = await control.sendTo({instanceId: target.id}, request);
			setReply(answer.trim() || "Done. The game sent no reply.");
		} catch (err) {
			setProblem(err instanceof InvalidValue ? err.message
				: `No reply, so the command may or may not have run. ${problemOf(err)}`);
		} finally { setRunning(false); }
	};
	return <Modal open={open} destroyOnHidden title={`Run /${name}`} width={484} okText="Run now"
		cancelText="Close" onCancel={onClose} okButtonProps={{loading: running, disabled: !target}} onOk={run}
		afterOpenChange={visible => {
			if (!visible) { reset(); setServer(undefined); setValues({}); return; }
			const inputs = fields.current?.querySelectorAll("input");
			(inputs?.[1] ?? inputs?.[0])?.focus();
		}}>
		<div className="cr-command-form" ref={fields}>
			<div className="cr-field">
				<b>Instance</b>
				<Select aria-label="Instance" virtual={false} value={id} disabled={running}
					onChange={next => { reset(); setServer(next); }} placeholder="No instance is running"
					options={servers.map(({id: value, name: label, running: up}) => ({
						value, label: up ? label : `${label} (not running)`, disabled: !up, "aria-disabled": !up,
					}))} />
			</div>
			{command.parameters.map(({name: key, type, description}) => (
				<div key={key} className="cr-field">
					<b>{key}</b>
					{type === "number"
						? <InputNumber aria-label={key} disabled={running} placeholder={placeholders[type]}
							onChange={number => fill(key, number)} />
						: <Input aria-label={key} disabled={running} placeholder={placeholders[type]}
							onChange={event => fill(key, event.target.value)} />}
					{description && <span className="cr-muted">{description}</span>}
				</div>
			))}
			<div><b>Factorio RCON command</b><pre>{lineOrUsage(command, values)}</pre></div>
			<span className="cr-muted">This runs directly in the game
				{!command.enabled && ", even while off in Discord"}.
				Discord permissions aren’t checked.</span>
			{problem && <Typography.Text type="danger" role="alert">{problem}</Typography.Text>}
			{reply && <div role="status" aria-label="Reply">
				<b>Game reply · {target?.name}</b><pre>{reply}</pre>
			</div>}
		</div>
	</Modal>;
}
