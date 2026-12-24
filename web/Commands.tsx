import {useEffect, useRef, useState} from "react";
import {DatabaseOutlined, EditOutlined, PlayCircleOutlined} from "@ant-design/icons";
import {useAccount} from "@clusterio/web_ui";
import {Button, message, Spin, Typography} from "antd";
import type {DiscordCommand} from "../lib/discordCommands.js";
import {AccessDialog, AccessSummary, useGuilds} from "./CommandAccess.js";
import {accessOf, type Access} from "./mergeCommand.js";
import {CommandEditor, CommandSwitch, instanceName, type Draft} from "./CommandEditor.js";
import {CommandPicker} from "./CommandPicker.js";
import {RunDialog} from "./RunDialog.js";
import {useCommands, type CommandServer} from "./useCommands.js";
import {useCommandLeave, type LeaveCommands} from "./useCommandLeave.js";
import "./Commands.css";

interface Edit {
	initial: Draft;
	draft: Draft;
	deleted?: boolean;
}

function begin(name: string, command: DiscordCommand): Edit {
	const draft = {name, command};
	return {initial: draft, draft};
}

const expectedOf = ({initial, deleted}: Edit) => (initial.name && !deleted ? initial.command : null);

function recover(edit: Edit, apply: (next: Edit) => void) {
	const {name, command} = edit.draft;
	return {
		draft: command,
		update(stored: DiscordCommand | null, merged: DiscordCommand) {
			if (!stored) { apply({...edit, deleted: true}); return; }
			apply({initial: {name, command: stored}, draft: {name, command: merged}});
		},
	};
}

function newCommand(guild: string): Edit {
	return begin("", {
		enabled: true, description: "", run: "", parameters: [], servers: [], allServers: false,
		guild, roles: [], people: [],
	});
}

function Summary({name, command, servers, toggle, children, disabled, onEdit, onDelete, onRun, editButton}: {
	editButton: React.RefObject<HTMLButtonElement>,
	name: string, command: DiscordCommand, servers: readonly CommandServer[], toggle: React.ReactNode,
	children: React.ReactNode, disabled: boolean, onEdit(): void, onDelete(): void, onRun(): void,
}) {
	return <section className="cr-panel">
		<div className="cr-between"><h2 tabIndex={-1}>/{name}</h2>{toggle}</div>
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
				<Button ref={editButton} icon={<EditOutlined aria-hidden />} disabled={disabled} onClick={onEdit}>
					Edit command
				</Button>
				<Button type="link" danger disabled={disabled} onClick={onDelete}>Delete…</Button>
			</div>
			<Button icon={<PlayCircleOutlined aria-hidden />} disabled={disabled} onClick={onRun}>Run…</Button>
		</div>
	</section>;
}

function useCommandEdits(leave: LeaveCommands, active: boolean, servers: readonly CommandServer[]) {
	const data = useCommands(servers, active);
	const [feedback, messages] = message.useMessage({maxCount: 1});
	const {commands, save, saving, clear, typed, ask, asking} = data;
	const [selected, setSelected] = useState("");
	const [edit, setEdit] = useState<Edit>();
	const [access, setAccess] = useState<Edit>();
	useEffect(() => { if (!active) { setAccess(undefined); } }, [active]);
	const maySave = Boolean(useAccount().hasPermission("core.instance.send_rcon"));
	const disabled = !maySave || saving;
	const guilds = useGuilds();
	const names = Object.keys(commands ?? {}).sort((a, b) => a.localeCompare(b));
	const name = names.includes(selected) ? selected : names[0] ?? "";
	const current = commands?.[name];
	const creating = edit?.initial.name === "";
	const dirty = edit && JSON.stringify(edit.initial) !== JSON.stringify(edit.draft);
	const accessDirty = access && JSON.stringify(access.initial) !== JSON.stringify(access.draft);
	const discard = (target: string) => ask({
		title: "Discard unsaved changes?", accept: "Discard changes", cancel: "Keep editing",
		body: `Your changes to ${target ? `/${target}` : "the new command"} will be lost.`,
	});
	const close = async () => {
		if (saving || asking) { return false; }
		if ((dirty || accessDirty) && !await discard(edit?.initial.name ?? name)) { return false; }
		setEdit(undefined);
		setAccess(undefined);
		clear();
		return true;
	};
	useCommandLeave(leave, active && Boolean(edit || access), Boolean(dirty || accessDirty), close);
	const change = (draft: Draft) => { if (edit && !disabled) { typed(); setEdit({...edit, draft}); } };
	const submit = async () => {
		if (!edit || disabled) { return; }
		const {name: target, command} = edit.draft;
		const saved = await save(target, command, expectedOf(edit), guilds.label(command.guild),
			recover(edit, setEdit));
		if (saved) {
			setSelected(target);
			setEdit(undefined);
			void feedback.success(`/${target} saved`);
		}
	};
	const grant = async () => {
		if (!access || disabled) { return; }
		const {name: target, command} = access.draft;
		if (edit) {
			change(access.draft);
		} else {
			const saved = await save(target, command, expectedOf(access), guilds.label(command.guild),
				recover(access, setAccess));
			if (!saved) { return; }
			setSelected(target);
			void feedback.success(`Access saved for /${target}`);
		}
		setAccess(undefined);
	};
	const toggle = async (enabled: boolean) => {
		if (disabled) { return; }
		if (edit && !expectedOf(edit)) {
			change({...edit.draft, command: {...edit.draft.command, enabled}});
			return;
		}
		const expected = edit?.initial.command ?? current;
		if (!expected) { return; }
		const next = {...expected, enabled};
		const target = edit?.initial.name ?? name;
		const recovery = edit && recover(edit, setEdit);
		if (!await save(target, next, expected, guilds.label(next.guild), recovery)) { return; }
		void feedback.success(`/${target} is ${enabled ? "on" : "off"} in Discord`);
		if (edit) {
			const update = (draft: Draft) => ({...draft, command: {...draft.command, enabled}});
			setEdit({initial: update(edit.initial), draft: update(edit.draft)});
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
		if (!edit) { clear(); }
		setAccess(begin(edit?.draft.name ?? name, shown));
	};
	const accessDialog = access && {
		name: access.draft.name, original: accessOf(access.initial.command), value: accessOf(access.draft.command),
		editing: Boolean(edit), saving: disabled, problem: !edit && data.problem, onSave: grant,
		onChange(value: Access) {
			if (disabled) { return; }
			typed();
			const draft = {...access.draft, command: {...access.draft.command, ...value}};
			setAccess({...access, draft});
		},
		async onCancel() {
			if (saving || (accessDirty && !await discard(access.draft.name))) { return; }
			setAccess(undefined);
			if (!edit) { clear(); }
		},
	};
	const addButton = useRef<HTMLElement | null>(null);
	const picker = {
		names, current: creating ? "" : name, disabled,
		async onPick(next: string) { if (await close()) { setSelected(next); } },
		async onAdd(button: HTMLElement) {
			addButton.current = button;
			if (await close()) { setEdit(newCommand(guilds.list?.length === 1 ? guilds.list[0].id : "")); }
		},
	};
	const editor = edit && {
		draft: edit.draft, creating, example: !names.includes("online"), saving: disabled,
		problem: access ? "" : data.problem, onChange: change, onSave: submit, onCancel: close,
	};
	const summary = current && !edit && {
		name, command: current, disabled, onEdit() { clear(); setEdit(begin(name, current)); }, onDelete: remove,
	};
	return {
		data, messages, maySave, disabled, picker, editor, summary, accessDialog, shown, editAccess, toggle, addButton,
	};
}

export function CommandsTab({servers, leave, active}: {
	servers: readonly CommandServer[], leave: LeaveCommands, active: boolean,
}) {
	const [running, setRunning] = useState(false);
	const {
		data, messages, maySave, disabled, picker, editor, summary, accessDialog, shown, editAccess, toggle, addButton,
	} = useCommandEdits(leave, active, servers);
	const editButton = useRef<HTMLButtonElement>(null);
	const stack = useRef<HTMLDivElement>(null);
	const previous = useRef({editing: false, name: ""});
	useEffect(() => {
		if (!active) { setRunning(false); }
		if (active && previous.current.editing && !editor) { (editButton.current ?? addButton.current)?.focus(); }
		const old = previous.current.name;
		if (active && old && !editor && !picker.names.includes(old)) {
			(stack.current?.querySelector("h2") ?? stack.current)?.focus();
		}
		previous.current = {editing: Boolean(editor), name: picker.current};
	}, [active, editor, picker, addButton]);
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
			<div ref={stack} tabIndex={-1} className="cr-template-stack cr-command-stack">
				{editor && <CommandEditor {...editor} servers={servers} toggle={switchControl}>
					{audience}
				</CommandEditor>}
				{summary && <Summary {...summary} servers={servers} toggle={switchControl}
					editButton={editButton} onRun={() => setRunning(true)}>
					{audience}
				</Summary>}
				{!shown && <section className="cr-panel">No commands yet.</section>}
			</div>
		</div>
		{summary && <RunDialog key={summary.name} open={running} name={summary.name} command={summary.command}
			onClose={() => setRunning(false)}
			servers={servers.filter(server => summary.command.servers.includes(server.id))} />}
		<AccessDialog dialog={accessDialog} />
		{confirmation}
		{messages}
	</div>;
}
