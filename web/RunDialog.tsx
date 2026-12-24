import {useContext, useRef, useState} from "react";
import {InstanceSendRconRequest} from "@clusterio/lib";
import {ControlContext} from "@clusterio/web_ui";
import {Input, InputNumber, Modal, Select, Typography} from "antd";
import {commandLine, InvalidValue, usageOf, type CommandValues, type DiscordCommand} from "../lib/discordCommands.js";
import {useLogger} from "./LoggerContext.js";
import {explain, type CommandServer} from "./useCommands.js";

function lineOrUsage(logger: ReturnType<typeof useLogger>, command: DiscordCommand, values: CommandValues) {
	try { return commandLine(command, values); } catch (err) {
		if (err instanceof InvalidValue) { return usageOf(command); }
		return explain(logger, err, "Couldn't preview this command. Check its parameters.");
	}
}

const placeholders = {player: "Player name", text: "One word", number: "Whole number"};

type Outcome = {kind: "sending"} | {kind: "reply", name: string, text: string} | {kind: "error", text: string};

/** The dashboard sends one RCON request, even for a command that is off in Discord. */
export function RunDialog({open, name, command, servers, onClose}: {
	open: boolean, name: string, command: DiscordCommand, servers: readonly CommandServer[], onClose(): void,
}) {
	const control = useContext(ControlContext);
	const logger = useLogger();
	const fields = useRef<HTMLDivElement>(null);
	const [server, setServer] = useState<number>();
	const [values, setValues] = useState<CommandValues>({});
	const [outcome, setOutcome] = useState<Outcome>();
	const running = outcome?.kind === "sending";
	const reset = () => setOutcome(undefined);
	const fill = (parameter: string, value: unknown) => { reset(); setValues({...values, [parameter]: value}); };
	const id = server ?? servers.find(item => item.running)?.id;
	const target = servers.find(item => item.id === id && item.running);
	const run = async () => {
		if (running || !target) { return; }
		// Closing the dialog clears the pending request. A later run has its own identity.
		const pending: Outcome = {kind: "sending"};
		setOutcome(pending);
		const finish = (result: Outcome) => setOutcome(current => (current === pending ? result : current));
		try {
			const request = new InstanceSendRconRequest(commandLine(command, values));
			const answer = await control.sendTo({instanceId: target.id}, request);
			finish({kind: "reply", name: target.name, text: answer.trim() || "Done. The game sent no reply."});
		} catch (err) {
			finish({kind: "error", text: explain(logger, err,
				"No reply, so the command may or may not have run. Check the game before trying again.")});
		}
	};
	return <Modal open={open} destroyOnHidden title={`Run /${name}`} width={484} okText="Run now"
		cancelText="Close" onCancel={() => { reset(); onClose(); }}
		okButtonProps={{"aria-label": "Run now", loading: running, disabled: !target}} onOk={run}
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
			<div><b>Factorio RCON command</b><pre>{lineOrUsage(logger, command, values)}</pre></div>
			<span className="cr-muted">This runs directly in the game
				{!command.enabled && ", even while off in Discord"}.
				Discord permissions aren’t checked.</span>
			{outcome?.kind === "error" && <Typography.Text type="danger" role="alert">{outcome.text}</Typography.Text>}
			{outcome?.kind === "reply" && <div role="status" aria-label="Reply">
				<b>Game reply · {outcome.name}</b><pre>{outcome.text}</pre>
			</div>}
		</div>
	</Modal>;
}
