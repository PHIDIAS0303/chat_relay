import {useCallback, useContext, useEffect, useState} from "react";
import {InstanceSendRconRequest} from "@clusterio/lib";
import {ControlContext, useAccount} from "@clusterio/web_ui";
import {Button, Input, InputNumber, Modal, Popconfirm, Select, Spin, Switch, Typography} from "antd";
import {DiscordCommandsRequest, SaveDiscordCommandRequest, type SaveOutcome} from "../lib/commandMessages.js";
import {
	commandLine, InvalidValue, readCommand, usageOf, type Commands, type CommandValues, type DiscordCommand,
} from "../lib/discordCommands.js";
import {ALL_SERVERS, useLookups} from "./DiscordLookupContext.js";
import {Example, Parameters} from "./Parameters.js";
import {People} from "./People.js";
import {useLookup} from "./SelectById.js";

const {Text} = Typography;
const problemOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface CommandServer {
	readonly id: number;
	readonly name: string;
	readonly running: boolean;
}

function useCommands() {
	const control = useContext(ControlContext);
	const [commands, setCommands] = useState<Commands | null>(null);
	const [problem, setProblem] = useState("");
	const load = useCallback(async () => {
		try {
			setCommands(await control.send(new DiscordCommandsRequest()));
			setProblem("");
		} catch (err) { setProblem(problemOf(err)); }
	}, [control]);
	useEffect(() => { void load(); }, [load]);
	/** Resolves once the list shows what is stored now, also after a refusal. */
	const save = async (
		name: string, next: DiscordCommand | null, expected: DiscordCommand | null, replace = false,
	) => {
		try {
			return await control.send(new SaveDiscordCommandRequest(name, next, expected, replace));
		} finally { await load(); }
	};
	return {commands, problem, load, save};
}

const EMPTY: DiscordCommand = {
	enabled: true, description: "", run: "/", parameters: [], servers: [], allServers: false,
	guild: "", roles: [], people: [],
};

function Field({label, hint, children}: {label: string, hint?: string, children: React.ReactNode}) {
	return <div className="cr-field"><b>{label}</b>{children}{hint && <span className="cr-muted">{hint}</span>}</div>;
}

function CommandForm({name: saved, command, servers, taken, onSave, onClose}: {
	/** Empty for a new command. */
	name: string, command: DiscordCommand | null, servers: readonly CommandServer[], taken: readonly string[],
	onSave(name: string, next: DiscordCommand, replace: boolean): Promise<SaveOutcome>, onClose(): void,
}) {
	const [name, setName] = useState(saved);
	const [draft, setDraft] = useState(command ?? EMPTY);
	const [problem, setProblem] = useState("");
	const [saving, setSaving] = useState(false);
	/** What the bot already has under this name. The next click replaces it, unless something is changed first. */
	const [other, setOther] = useState<string | null>(null);
	const edited = () => { setProblem(""); setOther(null); };
	const set = (change: Partial<DiscordCommand>) => { setDraft({...draft, ...change}); edited(); };
	const lookups = useLookups();
	const guilds = useLookup(lookups.servers, ALL_SERVERS);
	const answer = useLookup(lookups.roles, draft.guild || null);
	const roles = answer?.state === "answered" && answer.result.listed ? answer.result.roles : undefined;
	const unlisted = !roles && Boolean(answer) && answer?.state !== "asking";
	const gone = roles ? draft.roles.filter(id => !roles.some(role => role.id === id)) : [];
	const save = async () => {
		try {
			readCommand(name, draft);
			if (!saved && taken.includes(name)) { throw new Error(`/${name} exists already. Edit that one instead.`); }
			setSaving(true);
			const outcome = await onSave(name, draft, other !== null);
			if (outcome.saved) { onClose(); return; }
			setOther(outcome.taken);
			setSaving(false);
		} catch (err) {
			setProblem(problemOf(err));
			setSaving(false);
		}
	};
	return <Modal open title={saved ? `Edit /${saved}` : "Add a command"} onOk={save}
		okText={other === null ? "Save" : "Replace it"} okButtonProps={{loading: saving, danger: other !== null}}
		cancelButtonProps={{disabled: saving}} onCancel={saving ? undefined : onClose}
	>
		<div className="cr-command-form">
			<Field label="Name in Discord" hint="Lowercase letters, digits, - and _">
				<Input aria-label="Name in Discord" prefix="/" value={name} disabled={Boolean(saved)} maxLength={32}
					onChange={event => { setName(event.target.value); edited(); }} />
			</Field>
			<Field label="Description">
				<Input aria-label="Description" value={draft.description} maxLength={100}
					onChange={event => set({description: event.target.value})} />
			</Field>
			<Field label="Game command" hint="What you would type in the game, such as /kick">
				<Input aria-label="Game command" className="cr-code" value={draft.run} maxLength={500}
					onChange={event => set({run: event.target.value})} />
			</Field>
			<Field label="Parameters" hint="What people fill in. The game gets them after the command, in this order.">
				<Parameters value={draft.parameters} onChange={parameters => set({parameters})} />
				<Example name={name} command={draft} />
			</Field>
			<Field label="Game servers">
				<Select aria-label="Game servers" mode="multiple" value={draft.servers} optionFilterProp="label"
					options={servers.map(({id, name: label}) => ({value: id, label}))}
					onChange={next => set({servers: next})} />
			</Field>
			{draft.servers.length > 1 && <label className="cr-all-servers">
				<Switch size="small" checked={draft.allServers} onChange={allServers => set({allServers})} />
				Offer “All servers”, which runs it on all of these at once
			</label>}
			<Field label="Discord server">
				<Select aria-label="Discord server" value={draft.guild || undefined}
					loading={guilds?.state === "asking"}
					options={guilds?.state === "answered"
						? guilds.result.servers.map(({id, name: label}) => ({value: id, label})) : []}
					onChange={guild => set({guild, roles: [], people: []})} />
			</Field>
			<Field label="Roles that can use it"
				hint={unlisted ? "Discord did not list the roles. Try again later." : "Discord admins always can."}>
				<Select aria-label="Roles that can use it" mode="multiple" disabled={!draft.guild || unlisted}
					loading={answer?.state === "asking"} value={draft.roles} optionFilterProp="label"
					options={[
						...(roles ?? []).map(({id, name: label}) => ({value: id, label})),
						...gone.map(id => ({value: id, label: "Deleted role"})),
					]}
					onChange={next => set({roles: next})} />
			</Field>
			<Field label="People who can use it"
				hint="Access goes by the ID. Usernames only help you to recognize people.">
				<People guild={draft.guild} value={draft.people} onChange={people => set({people})} />
			</Field>
			{problem && <Text type="danger" role="alert">{problem}</Text>}
			{other !== null && <Text type="warning" role="alert">
				The bot already has /{name} there: “{other}”. Another tool can depend on it.</Text>}
		</div>
	</Modal>;
}

/** The line that the game gets, or how the command is used until everything is filled in. */
function lineOrUsage(command: DiscordCommand, values: CommandValues) {
	try { return commandLine(command, values); } catch { return usageOf(command); }
}

/**
 * Try a command from the dashboard, also while it is turned off in Discord. It goes through Clusterio's own request,
 * which checks for the Send RCON permission.
 */
function RunDialog({name, command, servers, onClose}: {
	name: string, command: DiscordCommand, servers: readonly CommandServer[], onClose(): void,
}) {
	const control = useContext(ControlContext);
	const [server, setServer] = useState(servers.find(({running}) => running)?.id);
	const [values, setValues] = useState<CommandValues>({});
	const [reply, setReply] = useState<string | null>(null);
	const [problem, setProblem] = useState("");
	const [running, setRunning] = useState(false);
	const fill = (parameter: string, value: unknown) => setValues({...values, [parameter]: value});
	const run = async (instanceId: number) => {
		setProblem("");
		setReply(null);
		setRunning(true);
		try {
			setReply(await control.sendTo({instanceId}, new InstanceSendRconRequest(commandLine(command, values))));
		} catch (err) {
			setProblem(err instanceof InvalidValue ? err.message
				: `No reply, so the command may or may not have run. ${problemOf(err)}`);
		} finally { setRunning(false); }
	};
	return <Modal open title={`Run /${name} now`} okText="Run now" cancelText="Close" onCancel={onClose}
		okButtonProps={{loading: running, disabled: server === undefined}}
		onOk={() => { if (server !== undefined) { void run(server); } }}
	>
		<div className="cr-command-form">
			<Field label="Game server">
				<Select aria-label="Game server" value={server} onChange={setServer} placeholder="No server is running"
					options={servers.map(({id, name: label, running: up}) => (
						{value: id, label: up ? label : `${label} (not running)`, disabled: !up}
					))} />
			</Field>
			{command.parameters.map(({name: parameter, type, description}) => (
				<Field key={parameter} label={parameter} hint={description}>{type === "number"
					? <InputNumber aria-label={parameter} onChange={number => fill(parameter, number)} />
					: <Input aria-label={parameter} onChange={event => fill(parameter, event.target.value)} />}</Field>
			))}
			<span>The game runs <code>{lineOrUsage(command, values)}</code></span>
			{problem && <Text type="danger" role="alert">{problem}</Text>}
			{reply !== null && <pre className="cr-command-reply" aria-label="Reply" role="status">
				{reply.trim() || "Done. The game sent no reply."}</pre>}
		</div>
	</Modal>;
}

/** Who can use a command, in a few words. */
function audience({roles, people}: DiscordCommand) {
	const count = (items: readonly string[], one: string, many: string) => (
		items.length ? [`${items.length} ${items.length === 1 ? one : many}`] : []
	);
	return ["Admins", ...count(roles, "role", "roles"), ...count(people, "person", "people")].join(", ");
}

/** The commands that people in Discord can run in a game. */
export function CommandsTab({servers}: {servers: readonly CommandServer[]}) {
	const {commands, problem, load, save} = useCommands();
	const [editing, setEditing] = useState<{name: string, command: DiscordCommand | null} | null>(null);
	const [trying, setTrying] = useState("");
	const [failed, setFailed] = useState("");
	const [note, setNote] = useState("");
	const maySave = Boolean(useAccount().hasPermission("core.instance.send_rcon"));
	const change = async (...args: Parameters<typeof save>) => {
		setFailed("");
		const outcome = await save(...args);
		setNote(outcome.saved && outcome.note || "");
		return outcome;
	};
	const attempt = (work: Promise<unknown>) => { work.catch(err => setFailed(problemOf(err))); };
	const nameOf = (id: number) => servers.find(server => server.id === id)?.name ?? `Deleted server ${id}`;
	if (problem) {
		return <Text type="danger" role="alert">Couldn’t read the commands: {problem}{" "}
			<Button type="link" size="small" onClick={load}>Try again</Button></Text>;
	}
	if (!commands) { return <Spin />; }
	const entries = Object.entries(commands).sort(([a], [b]) => a.localeCompare(b));
	return <section className="cr-panel cr-commands">
		<div className="cr-between">
			<h3>Commands in Discord</h3>
			<Button type="primary" disabled={!maySave} onClick={() => setEditing({name: "", command: null})}>
				Add command</Button>
		</div>
		<p className="cr-muted">
			Discord admins, and the people you choose, can run these in a game. At first, only admins see a new
			command. To show it to others, open Server Settings → Integrations in Discord.</p>
		{!maySave && <p className="cr-muted">You need the Send RCON permission to change commands.</p>}
		{failed && <Text type="danger" role="alert">{failed}</Text>}
		{note && <Text type="warning" role="status">{note}</Text>}
		{entries.length ? <table aria-label="Commands in Discord">
			<thead><tr><th>Command</th><th>Runs</th><th>Servers</th><th>Who</th><th>On</th><th /></tr></thead>
			<tbody>{entries.map(([name, command]) => <tr key={name}>
				<td><b>/{name}</b><div className="cr-muted">{command.description}</div></td>
				<td><code>{usageOf(command)}</code></td>
				<td>{command.servers.map(nameOf).join(", ")}{command.allServers && " · all at once"}</td>
				<td>{audience(command)}</td>
				<td><Switch size="small" aria-label={`/${name} is on`} checked={command.enabled} disabled={!maySave}
					onChange={enabled => attempt(change(name, {...command, enabled}, command))} /></td>
				<td className="cr-command-actions">
					<Button size="small" disabled={!maySave} aria-label={`Run /${name} now`}
						onClick={() => setTrying(name)}>Run now</Button>
					<Button size="small" disabled={!maySave} aria-label={`Edit /${name}`}
						onClick={() => setEditing({name, command})}>Edit</Button>
					<Popconfirm title={`Delete /${name}?`} okText="Delete"
						onConfirm={() => attempt(change(name, null, command))}>
						<Button size="small" danger disabled={!maySave} aria-label={`Delete /${name}`}>Delete</Button>
					</Popconfirm>
				</td>
			</tr>)}</tbody>
		</table> : <p>No commands yet.</p>}
		{commands[trying] && <RunDialog name={trying} command={commands[trying]} onClose={() => setTrying("")}
			servers={servers.filter(({id}) => commands[trying].servers.includes(id))} />}
		{editing && <CommandForm {...editing} servers={servers} onClose={() => setEditing(null)}
			taken={Object.keys(commands)}
			// The list is read again after a refusal, so a second try replaces what it shows now.
			onSave={(name, next, replace) => (
				change(name, next, editing.command && (commands[editing.name] ?? null), replace)
			)} />}
	</section>;
}
