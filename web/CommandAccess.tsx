import {useRef, useState} from "react";
import {EditOutlined, TeamOutlined} from "@ant-design/icons";
import {Button, Input, Modal, Select, Typography, type InputRef} from "antd";
import type {DiscordCommand} from "../lib/discordCommands.js";
import {ALL_SERVERS, useLookups} from "./DiscordLookupContext.js";
import {Choice, Member, People} from "./People.js";
import {useLookup} from "./SelectById.js";

export type Access = Pick<DiscordCommand, "guild" | "roles" | "people">;
export const accessOf = ({guild, roles, people}: Access): Access => ({guild, roles, people});

export function useGuilds() {
	const answer = useLookup(useLookups().servers, ALL_SERVERS);
	const list = answer?.state === "answered" && answer.result.listed ? answer.result.servers : undefined;
	const loading = !answer || answer.state === "asking";
	const label = (id: string) => {
		if (!id) { return "Choose a Discord server"; }
		if (loading) { return `Loading… (${id})`; }
		if (!list) { return `Discord did not answer (${id})`; }
		return list.find(server => server.id === id)?.name ?? `Missing server (${id})`;
	};
	return {list, loading, label};
}

function useRoles({guild, roles}: Access) {
	const answer = useLookup(useLookups().roles, guild || null);
	const listed = answer?.state === "answered" && answer.result.listed ? answer.result.roles : undefined;
	const loading = !answer || answer.state === "asking";
	const unknown = roles.filter(id => !listed?.some(role => role.id === id));
	let fallback = loading ? "Loading…" : "Discord did not answer";
	if (listed) { fallback = "Deleted role"; }
	const options = [...listed ?? [], ...unknown.map(id => ({id, name: `${fallback} (${id})`}))];
	return {options, unavailable: guild && !loading && !listed};
}

export function AccessSummary({command, disabled, onEdit}: {
	command: DiscordCommand, disabled: boolean, onEdit(): void,
}) {
	const {guild, enabled, roles, people} = command;
	const servers = useGuilds();
	const {options} = useRoles(command);
	return <>
		<div className="cr-between">
			<h3><TeamOutlined />{enabled ? "Who can use it" : "Access when on"}</h3>
			<Button type="link" icon={<EditOutlined aria-hidden />} disabled={disabled} onClick={onEdit}>
				Edit access
			</Button>
		</div>
		<dl className="cr-command-access">
			<dt>Discord server</dt><dd>{servers.label(guild)}</dd>
			{!roles.length && !people.length ? <><dt>Access</dt><dd>Discord admins only</dd></>
				: <><dt>Discord admins</dt><dd>Always allowed</dd></>}
			{roles.length > 0 && <>
				<dt>Roles</dt><dd>{roles.map(id => options.find(role => role.id === id)?.name).join(", ")}</dd>
			</>}
			{people.length > 0 && <>
				<dt>People</dt><dd>{people.map(id => <Member key={id} id={id} guild={guild} />)}</dd>
			</>}
		</dl>
	</>;
}

export function AccessDialog({name, original, value, editing, saving, problem, onChange, onSave, onCancel}: {
	name: string, original: Access, value: Access, editing: boolean, saving: boolean, problem: string,
	onChange(next: Access): void, onSave(): void, onCancel(): void,
}) {
	const {guild, roles, people} = value;
	const servers = useGuilds();
	const {options, unavailable} = useRoles(value);
	const [text, setText] = useState("");
	const input = useRef<InputRef>(null);
	const query = text.trim().replace(/^@/, "").toLowerCase();
	const matches = options.filter(role => role.name.toLowerCase().includes(query) || role.id.includes(query));
	const choices = servers.list?.map(server => ({value: server.id, label: server.name})) ?? [];
	if (guild && !choices.some(item => item.value === guild)) {
		choices.push({value: guild, label: servers.label(guild)});
	}
	return <Modal open width={484} title={name ? `Who can use /${name}?` : "Who can use this command?"}
		onCancel={onCancel} onOk={onSave} okText={editing ? "Done" : "Save access"}
		confirmLoading={saving} cancelButtonProps={{disabled: saving}}
		afterOpenChange={open => {
			if (open && !document.activeElement?.matches("input")) { input.current?.focus(); }
		}}>
		<div className="cr-command-form">
			<div className="cr-field">
				<b>Discord server</b>
				<Select aria-label="Discord server" virtual={false} options={choices} value={guild || undefined}
					placeholder="Choose a Discord server" disabled={!servers.list || saving} loading={servers.loading}
					onChange={next => { setText(""); onChange({guild: next, roles: [], people: []}); }} />
			</div>
			{guild !== original.guild && <Typography.Text type="warning">
				Changing servers clears the selected roles and people.
			</Typography.Text>}
			<span className="cr-muted">Discord admins always have access.</span>
			<label className="cr-field"><b>Roles and people</b>
				<Input autoFocus ref={input} type="search" autoComplete="off"
					placeholder="Search by role, username or ID"
					value={text} maxLength={100} disabled={!guild || saving}
					onChange={event => setText(event.target.value)} />
			</label>
			<div className="cr-command-choices" key={guild}>
				{unavailable && <span className="cr-muted">Discord did not list the roles. Try again later.</span>}
				{matches.length > 0 && <b className="cr-muted">Roles</b>}
				{matches.map(role => <Choice key={role.id} id={role.id} selected={roles}
					onChange={next => onChange({...value, roles: next})}>{role.name}</Choice>)}
				<People guild={guild} query={query} selected={people} matchingRoles={matches.length > 0}
					onChange={next => onChange({...value, people: next})} />
			</div>
			<span className="cr-muted">Access follows the user ID. To make the command visible in Discord,
				check Server Settings → Integrations.</span>
			{problem && <Typography.Text type="danger" role="alert">{problem}</Typography.Text>}
		</div>
	</Modal>;
}
