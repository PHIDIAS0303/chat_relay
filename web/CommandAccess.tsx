import {useRef, useState} from "react";
import {EditOutlined, TeamOutlined} from "@ant-design/icons";
import {Button, Input, Modal, Select, Switch, Typography, type InputRef} from "antd";
import type {DiscordCommand} from "../lib/discordCommands.js";
import {ALL_SERVERS, useLookups} from "./DiscordLookupContext.js";
import {Choice, Member, People} from "./People.js";
import {useLookup} from "./SelectById.js";
import {FindPeopleRequest} from "../lib/lookupMessages.js";

type Access = Pick<DiscordCommand, "guild" | "allowDiscordAdmins" | "roles" | "people">;
export const accessOf = ({guild, allowDiscordAdmins, roles, people}: Access): Access => (
	{guild, allowDiscordAdmins, roles, people}
);

export function useGuilds() {
	const answer = useLookup(useLookups().servers, ALL_SERVERS);
	const list = answer?.state === "answered" && answer.result.listed ? answer.result.servers : undefined;
	const loading = !answer || answer.state === "asking";
	const label = (id: string) => {
		if (!id) { return "Choose a Discord server"; }
		if (loading) { return `Loading… (${id})`; }
		if (answer.state === "denied") { return `Not checked (${id})`; }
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
	return {options, listed, unavailable: guild && !loading && !listed};
}

export function AccessSummary({command, disabled, onEdit}: {
	command: DiscordCommand, disabled: boolean, onEdit(): void,
}) {
	return <>
		<div className="cr-between">
			<h3><TeamOutlined />{command.enabled ? "Who can use it" : "Access when on"}</h3>
			<Button type="link" icon={<EditOutlined aria-hidden />} disabled={disabled} onClick={onEdit}>
				Edit access
			</Button>
		</div>
		<AccessDetails command={command} />
	</>;
}

export function AccessDetails({command}: {command: DiscordCommand}) {
	const {guild, allowDiscordAdmins, roles, people} = command;
	const servers = useGuilds();
	const {options} = useRoles(command);
	return <dl className="cr-command-access">
		<dt>Discord server</dt><dd>{servers.label(guild)}</dd>
		{!roles.length && !people.length
			? <><dt>Access</dt><dd>{allowDiscordAdmins ? "Discord admins only" : "No one"}</dd></>
			: <><dt>Discord admins</dt><dd>{allowDiscordAdmins ? "All" : "By role or user ID only"}</dd></>}
		{roles.length > 0 && <>
			<dt>Roles</dt><dd>{roles.map(id => options.find(role => role.id === id)?.name).join(", ")}</dd>
		</>}
		{people.length > 0 && <>
			<dt>People</dt><dd>{people.map(id => <Member key={id} id={id} guild={guild} />)}</dd>
		</>}
	</dl>;
}

interface AccessProps {
	name: string;
	original: Access;
	value: Access;
	editing: boolean;
	saving: boolean;
	problem: React.ReactNode;
	onChange(next: Access): void;
	onSave(): void;
	onCancel(): void;
}

export function AccessDialog({dialog}: {dialog?: AccessProps}) {
	const input = useRef<InputRef>(null);
	const name = dialog?.name;
	const accept = dialog?.editing ? "Done" : "Save access";
	return <Modal open={Boolean(dialog)} width={484} centered
		title={name ? `Who can use /${name}?` : "Who can use this command?"}
		onCancel={dialog?.onCancel} onOk={dialog?.onSave} okText={accept} okButtonProps={{"aria-label": accept}}
		confirmLoading={dialog?.saving} cancelButtonProps={{disabled: dialog?.saving}}
		afterOpenChange={open => {
			// Only move focus from the dialog wrapper. A control may already be handling a key press.
			const search = input.current?.input;
			if (open && search && document.activeElement?.contains(search)) { search.focus(); }
		}}>
		{dialog && <AccessFields {...dialog} input={input} />}
	</Modal>;
}

function AccessFields({original, value, saving, problem, onChange, input}: AccessProps & {
	input: React.RefObject<InputRef>,
}) {
	const {guild, allowDiscordAdmins, roles, people} = value;
	const servers = useGuilds();
	const {options, listed, unavailable} = useRoles(value);
	const [text, setText] = useState("");
	const query = text.trim().replace(/^@/, "").toLowerCase();
	const matches = options.filter(role => role.name.toLowerCase().includes(query) || role.id.includes(query));
	const choices = servers.list?.map(server => ({value: server.id, label: server.name})) ?? [];
	const known = choices.some(item => item.value === guild);
	if (guild && !known) {
		choices.push({value: guild, label: servers.label(guild)});
	}
	return <div className="cr-command-form">
		<div className="cr-field">
			<b>Discord server</b>
			<Select aria-label="Discord server" virtual={false} options={choices} value={guild || undefined}
				placeholder="Choose a Discord server" disabled={!servers.list || saving} loading={servers.loading}
				onChange={next => {
					setText("");
					onChange(next === original.guild ? original : {
						guild: next, allowDiscordAdmins: false, roles: [], people: [],
					});
				}} />
		</div>
		{original.guild && guild !== original.guild && <Typography.Text type="warning">
			Changing servers clears administrator access, roles and people.
		</Typography.Text>}
		<label className="cr-command-inline">
			<Switch size="small" aria-label="Allow all Discord administrators" checked={allowDiscordAdmins === true}
				disabled={saving || (!allowDiscordAdmins && (!known || !listed))}
				onChange={checked => onChange({...value, allowDiscordAdmins: checked})} />
			Allow all Discord administrators
		</label>
		<label className="cr-field"><b>Roles and people</b>
			<Input ref={input} type="search" autoComplete="off"
				placeholder="Search by role, username or ID"
				value={text} maxLength={FindPeopleRequest.jsonSchema.properties.text.maxLength}
				disabled={!guild || saving}
				onChange={event => setText(event.target.value)} />
		</label>
		<div className="cr-command-choices" key={guild}>
			{unavailable && <span className="cr-muted">Discord did not list the roles. Try again later.</span>}
			{matches.length > 0 && <b className="cr-muted">Roles</b>}
			{matches.map(role => <Choice key={role.id} id={role.id} selected={roles}
				disabled={!listed && !roles.includes(role.id)}
				onChange={next => onChange({...value, roles: next})}>{role.name}</Choice>)}
			<People guild={guild} query={query} selected={people} matchingRoles={matches.length > 0}
				onChange={next => onChange({...value, people: next})} />
		</div>
		<span className="cr-muted">Access follows the user ID. To make the command visible in Discord,
			check Server Settings → Integrations.</span>
		{problem}
	</div>;
}
