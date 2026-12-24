import {useRef} from "react";
import {DatabaseOutlined} from "@ant-design/icons";
import {Button, Checkbox, Input, Switch} from "antd";
import {
	MAX_INSTANCES, MAX_DESCRIPTION, MAX_NAME, MAX_RUN, NAME_PATTERN, type DiscordCommand,
} from "../lib/discordCommands.js";
import {Example, Parameters} from "./Parameters.js";
import type {CommandServer} from "./useCommands.js";

export function CommandSwitch({enabled, disabled, onChange}: {
	enabled: boolean, disabled: boolean, onChange(enabled: boolean): void,
}) {
	const label = enabled ? "On in Discord" : "Off in Discord";
	return <label className="cr-command-inline">{label}
		<Switch aria-label={label} size="small" checked={enabled} disabled={disabled} onChange={onChange} />
	</label>;
}

export function instanceName(servers: readonly CommandServer[], id: number) {
	return servers.find(server => server.id === id)?.name ?? `Deleted instance ${id}`;
}

function promptFor(command: DiscordCommand) {
	if (!command.servers.length) { return "Choose where this command can run."; }
	if (command.servers.length === 1) { return "Discord uses this instance automatically."; }
	const hint = command.allServers ? "“All servers” runs on every selected instance." : "People choose one instance.";
	return `Discord asks for “server” automatically. ${hint}`;
}

function Instances({command, servers, update, group}: {
	command: DiscordCommand, servers: readonly CommandServer[], update(change: Partial<DiscordCommand>): void,
	group: React.RefObject<HTMLDivElement>,
}) {
	const ids = [...new Set([...servers.map(server => server.id), ...command.servers])];
	return <div>
		<div className="cr-between">
			<h3><DatabaseOutlined />Instances</h3>
			<label className="cr-command-inline">Allow all at once
				<Switch size="small" aria-label="Allow all at once" disabled={command.servers.length < 2}
					checked={command.allServers} onChange={allServers => update({allServers})} />
			</label>
		</div>
		<div className="cr-command-instances" ref={group}>
			{ids.map(id => {
				const chosen = command.servers.includes(id);
				const toggle = () => {
					const next = chosen ? command.servers.filter(one => one !== id) : [...command.servers, id];
					update({servers: next, allServers: next.length > 1 && command.allServers});
				};
				return <Checkbox key={id} checked={chosen} disabled={!chosen && command.servers.length >= MAX_INSTANCES}
					onChange={toggle}>{instanceName(servers, id)}</Checkbox>;
			})}
		</div>
		<span className="cr-muted">{ids.length ? promptFor(command) : "No instances available."}</span>
	</div>;
}

export interface Draft {
	name: string;
	command: DiscordCommand;
}

export function CommandEditor({draft, creating, example, servers, problem, saving, toggle, children,
	onChange, onCancel, onSave}: {
	draft: Draft, creating: boolean, example: boolean, servers: readonly CommandServer[], problem: React.ReactNode,
	saving: boolean, toggle: React.ReactNode, children: React.ReactNode,
	onChange(draft: Draft): void, onCancel(): void, onSave(): void,
}) {
	const group = useRef<HTMLDivElement>(null);
	const fields = useRef<HTMLElement>(null);
	const {name, command} = draft;
	const submit = () => {
		onSave();
		const invalid = fields.current?.querySelector<HTMLInputElement>("input:invalid");
		if (invalid) { invalid.focus(); return; }
		if (!command.servers.length) { group.current?.querySelector("input")?.focus(); }
	};
	const update = (patch: Partial<DiscordCommand>) => onChange({name, command: {...command, ...patch}});
	const start = () => {
		onChange({name: "online", command: {...command, description: "Show who is online.", run: "/players online"}});
		group.current?.querySelector("input")?.focus();
	};
	return <>
		<section className="cr-panel cr-command-fields" ref={fields}>
			<div className="cr-between"><h2>{creating ? "Add command" : `Edit /${name}`}</h2>{toggle}</div>
			{creating && example && <div className="cr-command-inline">
				<span className="cr-muted">Start with an example</span>
				<Button type="link" disabled={Boolean(name || command.run || command.description)} onClick={start}>
					Show who is online
				</Button>
			</div>}
			<div className={creating ? "cr-command-pair" : undefined}>
				{creating && <label className="cr-field"><b>Name in Discord</b>
					<Input aria-label="Name in Discord" autoFocus prefix="/" value={name} placeholder="online"
						required pattern={NAME_PATTERN}
						autoComplete="off" maxLength={MAX_NAME + 1} onChange={event => onChange({
							command, name: event.target.value.replace(/^\//, "").slice(0, MAX_NAME),
						})} />
				</label>}
				<label className="cr-field"><b>Description</b>
					<Input aria-label="Description" autoFocus={!creating} value={command.description}
						maxLength={MAX_DESCRIPTION}
						required pattern=".*\S.*"
						placeholder="Show who is online"
						onChange={event => update({description: event.target.value})} />
				</label>
			</div>
			{creating && <div className="cr-muted">The name can’t change after saving.</div>}
			<label className="cr-field"><b>Factorio RCON command</b>
				<Input aria-label="Factorio RCON command" className="cr-code" value={command.run} maxLength={MAX_RUN}
					placeholder="/players online" spellCheck={false} required pattern="/\S.*"
					onChange={event => update({run: event.target.value})} />
			</label>
			<Parameters value={command.parameters} onChange={parameters => update({parameters})} />
			<Instances command={command} servers={servers} update={update} group={group} />
		</section>
		<section className="cr-panel">{children}</section>
		<Example name={name} command={command} instance={instanceName(servers, command.servers[0])} />
		<div className="cr-panel cr-command-save">
			{problem}
			<div className="cr-command-inline">
				<Button disabled={saving} onClick={onCancel}>Cancel</Button>
				<Button type="primary" aria-label="Save command" loading={saving} onClick={submit}>Save command</Button>
			</div>
		</div>
	</>;
}
