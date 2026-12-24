import {useEffect, useRef, useState} from "react";
import {DatabaseOutlined, EditOutlined, PlayCircleOutlined} from "@ant-design/icons";
import {useAccount} from "@clusterio/web_ui";
import {Button, message, Spin, Typography} from "antd";
import type {DiscordCommand} from "../lib/discordCommands.js";
import {AccessDialog, AccessSummary, accessOf, useGuilds, type Access} from "./CommandAccess.js";
import {CommandEditor, CommandSwitch, instanceName, type Draft} from "./CommandEditor.js";
import {CommandPicker} from "./CommandPicker.js";
import {RunDialog} from "./RunDialog.js";
import {useCommands, type CommandServer} from "./useCommands.js";
import {useCommandLeave, type LeaveCommands} from "./useCommandLeave.js";
import "./Commands.css";

interface Edit {
	initial: Draft;
	draft: Draft;
	expected: DiscordCommand | null;
}

interface AccessEdit {
	initial: Access;
	value: Access;
	expected: DiscordCommand;
	name: string;
}

function newCommand(guild: string): Draft {
	return {name: "", command: {
		enabled: true, description: "", run: "", parameters: [], servers: [], allServers: false,
		guild, roles: [], people: [],
	}};
}

function Summary({name, command, servers, toggle, children, disabled, onEdit, onDelete, onRun}: {
	name: string, command: DiscordCommand, servers: readonly CommandServer[], toggle: React.ReactNode,
	children: React.ReactNode, disabled: boolean, onEdit(): void, onDelete(): void, onRun(): void,
}) {
	const title = useRef<HTMLHeadingElement>(null);
	useEffect(() => { title.current?.focus({preventScroll: true}); }, [name]);
	return <section className="cr-panel">
		<div className="cr-between"><h2 tabIndex={-1} ref={title}>/{name}</h2>{toggle}</div>
		<div className="cr-command-description">{command.description}</div>
		<div className="cr-command-section">{children}</div>
		<div className="cr-command-section">
			<h3><DatabaseOutlined />Instances</h3>
			<div className="cr-command-targets">{command.servers.map(id => instanceName(servers, id)).join(", ")}</div>
			{command.servers.length > 1 && <div className="cr-muted">{command.allServers
				? "People can choose one instance or run on all at once."
				: "People choose one instance in Discord."}</div>}
		</div>
		<div className="cr-command-section cr-between">
			<div className="cr-command-inline">
				<Button icon={<EditOutlined aria-hidden />} disabled={disabled} onClick={onEdit}>Edit command</Button>
				<Button type="link" danger disabled={disabled} onClick={onDelete}>Delete…</Button>
			</div>
			<Button icon={<PlayCircleOutlined aria-hidden />} disabled={disabled} onClick={onRun}>Run…</Button>
		</div>
	</section>;
}

function useCommandEdits(leave: LeaveCommands, active: boolean) {
	const data = useCommands();
	const [feedback, messages] = message.useMessage({maxCount: 1});
	const {commands, save, saving, clear, ask, confirmation} = data;
	const [selected, setSelected] = useState("");
	const [edit, setEdit] = useState<Edit>();
	const [access, setAccess] = useState<AccessEdit>();
	const maySave = Boolean(useAccount().hasPermission("core.instance.send_rcon"));
	const disabled = !maySave || saving;
	const guilds = useGuilds();
	const names = Object.keys(commands ?? {}).sort((a, b) => a.localeCompare(b));
	const name = names.includes(selected) ? selected : names[0] ?? "";
	const current = commands?.[name];
	const creating = edit?.expected === null;
	const dirty = edit && JSON.stringify(edit.initial) !== JSON.stringify(edit.draft);
	const accessDirty = access && JSON.stringify(access.initial) !== JSON.stringify(access.value);
	const discard = (target: string) => ask({
		title: "Discard unsaved changes?", accept: "Discard changes", cancel: "Keep editing",
		body: `Your changes to ${target ? `/${target}` : "the new command"} will be lost.`,
	});
	const close = async () => {
		if (saving || confirmation) { return false; }
		if ((dirty || accessDirty) && !await discard(edit?.initial.name ?? name)) { return false; }
		setEdit(undefined);
		setAccess(undefined);
		clear();
		return true;
	};
	useCommandLeave(leave, active && Boolean(edit || access), Boolean(dirty || accessDirty), close);
	const start = (initial: Draft, expected: DiscordCommand | null) => {
		clear();
		setEdit({initial, draft: initial, expected});
	};
	const change = (draft: Draft) => { if (edit && !disabled) { clear(); setEdit({...edit, draft}); } };
	const submit = async () => {
		if (!edit || disabled) { return; }
		const {draft, expected} = edit;
		const saved = await save(draft.name, draft.command, expected, guilds.label(draft.command.guild),
			latest => setEdit({...edit, expected: latest}));
		if (saved) {
			setSelected(draft.name);
			setEdit(undefined);
			void feedback.success(`/${draft.name} saved`);
		}
	};
	const grant = async () => {
		if (!access || disabled) { return; }
		const {value, expected} = access;
		if (edit) {
			change({...edit.draft, command: {...edit.draft.command, ...value}});
		} else {
			const saved = await save(access.name, {...expected, ...value}, expected, guilds.label(value.guild),
				latest => setAccess({...access, expected: latest}));
			if (!saved) { return; }
			void feedback.success(`Access saved for /${access.name}`);
		}
		setAccess(undefined);
	};
	const toggle = async (enabled: boolean) => {
		if (disabled) { return; }
		if (edit && creating) { change({...edit.draft, command: {...edit.draft.command, enabled}}); return; }
		const expected = edit?.expected ?? current;
		if (!expected) { return; }
		const next = {...expected, enabled};
		const target = edit?.initial.name ?? name;
		if (!await save(target, next, expected, guilds.label(next.guild))) { return; }
		void feedback.success(`/${target} is ${enabled ? "on" : "off"} in Discord`);
		if (edit) {
			const update = (draft: Draft) => ({...draft, command: {...draft.command, enabled}});
			setEdit({initial: update(edit.initial), draft: update(edit.draft), expected: next});
		}
	};
	const remove = async () => {
		if (!current || disabled || !await ask({
			title: `Delete /${name}?`, accept: "Delete",
			body: "It disappears from Discord, and its settings are gone. To pause it instead, turn it off.",
		})) { return; }
		if (await save(name, null, current, guilds.label(current.guild))) {
			setSelected("");
			void feedback.success(`/${name} is deleted`);
		}
	};
	const shown = edit?.draft.command ?? current;
	const editAccess = () => {
		if (!shown || disabled) { return; }
		clear();
		const initial = accessOf(shown);
		setAccess({initial, value: initial, expected: shown, name: edit?.draft.name ?? name});
	};
	const accessDialog = access && {
		name: access.name, original: access.initial, value: access.value, editing: Boolean(edit),
		saving: disabled, problem: data.problem, onSave: grant,
		onChange(value: Access) { if (!disabled) { clear(); setAccess({...access, value}); } },
		async onCancel() {
			if (!saving && (!accessDirty || await discard(access.name))) { setAccess(undefined); clear(); }
		},
	};
	const picker = {
		names, current: creating ? "" : name, disabled,
		async onPick(next: string) { if (await close()) { setSelected(next); } },
		async onAdd() { if (await close()) { start(newCommand(guilds.list?.[0]?.id ?? ""), null); } },
	};
	const editor = edit && {
		draft: edit.draft, creating, example: !names.includes("online"), saving: disabled,
		problem: access ? "" : data.problem, onChange: change, onSave: submit, onCancel: close,
	};
	const summary = current && !edit && {
		name, command: current, disabled, onEdit: () => start({name, command: current}, current), onDelete: remove,
	};
	return {
		data, messages, maySave, disabled, picker, editor, summary, accessDialog, shown, editAccess, toggle,
	};
}

export function CommandsTab({servers, leave, active}: {
	servers: readonly CommandServer[], leave: LeaveCommands, active: boolean,
}) {
	const [running, setRunning] = useState(false);
	const {
		data, messages, maySave, disabled, picker, editor, summary, accessDialog, shown, editAccess, toggle,
	} = useCommandEdits(leave, active);
	const {commands, loadingError, load, note, problem, confirmation} = data;
	const switchControl = shown && <CommandSwitch enabled={shown.enabled} disabled={disabled} onChange={toggle} />;
	const audience = shown && <AccessSummary command={shown} disabled={disabled} onEdit={editAccess} />;
	const error = loadingError && <Typography.Text type="danger" role="alert">
		Couldn’t read the commands: {loadingError} <Button type="link" onClick={load}>Try again</Button>
	</Typography.Text>;
	if (!commands) { return error || <Spin />; }
	return <div className="cr-dashboard cr-commands" onKeyDown={event => {
		if (event.key === "Escape" && !event.defaultPrevented && editor && !accessDialog) {
			void editor.onCancel();
		}
	}}>
		{error}
		{!maySave && <div className="cr-muted">You need the Send RCON permission to change commands.</div>}
		{note && <Typography.Text type="warning" role="status">{note}</Typography.Text>}
		{problem && !editor && !accessDialog && <Typography.Text type="danger" role="alert">{problem}</Typography.Text>}
		<div className="cr-template-grid">
			<CommandPicker commands={commands} {...picker} />
			<div className="cr-template-stack cr-command-stack">
				{editor && <CommandEditor {...editor} servers={servers} toggle={switchControl}>
					{audience}
				</CommandEditor>}
				{summary && <Summary {...summary} servers={servers} toggle={switchControl}
					onRun={() => setRunning(true)}>
					{audience}
				</Summary>}
				{!shown && <section className="cr-panel">No commands yet.</section>}
			</div>
		</div>
		{running && summary && <RunDialog name={summary.name} command={summary.command}
			onClose={() => setRunning(false)}
			servers={servers.filter(server => summary.command.servers.includes(server.id))} />}
		{accessDialog && <AccessDialog {...accessDialog} />}
		{confirmation}
		{messages}
	</div>;
}
