import {useEffect, useRef, useState} from "react";
import {DatabaseOutlined, EditOutlined, PlayCircleOutlined} from "@ant-design/icons";
import {useAccount} from "@clusterio/web_ui";
import {Button, message, Spin, Typography} from "antd";
import {changedGroups} from "../lib/commandEdit.js";
import type {DiscordCommand} from "../lib/discordCommands.js";
import {AccessDialog, AccessSummary, accessOf, useGuilds} from "./CommandAccess.js";
import {changes, CommandConflict} from "./CommandConflict.js";
import {CommandEditor, CommandSwitch, instanceName} from "./CommandEditor.js";
import {CommandPicker} from "./CommandPicker.js";
import {CommandQuestion} from "./CommandQuestion.js";
import {RunDialog} from "./RunDialog.js";
import {base, begin, create, refused, SAVED_AGAIN, useCommandDraft} from "./useCommandDraft.js";
import {useCommands, type CommandServer, type Result} from "./useCommands.js";
import {useCommandLeave, type LeaveCommands} from "./useCommandLeave.js";
import "./Commands.css";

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

type Data = ReturnType<typeof useCommands>;
type Editor = ReturnType<typeof useCommandDraft>;

function useSavedCommand(data: Data, editor: Editor, name: string, current?: DiscordCommand) {
	const [feedback, messages] = message.useMessage({maxCount: 1});
	const [notice, setNotice] = useState<{problem?: string, note?: string | null}>();
	const clear = () => setNotice(undefined);
	const success = (text: string, note: string | null) => { setNotice({note}); void feedback.success(text); };
	const report = (result: Result) => {
		if (result.kind === "error") { setNotice({problem: result.error}); }
		if (result.kind === "conflict" && current) {
			const info = result.stored ? changes(changedGroups(current, result.stored)) || SAVED_AGAIN
				: `Somebody deleted /${name}.`;
			setNotice({problem: [result.error, info].join(" ")});
		}
	};
	const toggle = async (enabled: boolean) => {
		const {edit} = editor;
		if (edit && !edit.stored) {
			editor.change({name: edit.name, command: {...edit.draft, enabled}});
			return;
		}
		const stored = edit?.stored ?? current;
		if (!stored) { return; }
		const draft = {...stored, enabled};
		const target = edit?.name ?? name;
		const result = await data.save({name: target, draft, stored});
		if (result.kind === "saved") {
			if (edit) {
				editor.set({
					...edit, stored: draft, draft: {...edit.draft, enabled}, error: undefined, notice: undefined,
				});
			}
			success(`/${target} is ${enabled ? "on" : "off"} in Discord`, result.note);
		} else if (edit) { editor.set(refused(edit, result)); } else { report(result); }
	};
	const remove = async () => {
		if (!current || !await data.ask({kind: "delete", name})) { return false; }
		const result = await data.save({name, stored: current, draft: null});
		if (result.kind !== "saved") { report(result); return false; }
		success(`/${name} is deleted`, result.note);
		return true;
	};
	return {toggle, remove, notice, clear, success, messages};
}

function useAccess(data: Data, editor: Editor, active: boolean) {
	const access = useCommandDraft(data);
	const {edit, set} = access;
	useEffect(() => { if (!active) { set(undefined); } }, [active, set]);
	const cancel = async () => {
		if (!edit || data.saving) { return; }
		if (!access.dirty || await data.ask({kind: "discard", name: edit.name})) { set(undefined); }
	};
	const grant = async () => {
		if (!edit || data.saving) { return undefined; }
		if (!editor.edit) { return access.submit(); }
		editor.change({name: edit.name, command: edit.draft});
		set(undefined);
		return undefined;
	};
	return {...access, cancel, grant};
}

function useLeave(leave: LeaveCommands, active: boolean, data: Data, editor: Editor, access: Editor,
	clear: () => void,
) {
	const {saving, question, ask} = data;
	const {edit} = editor;
	const dialog = access.edit;
	const dirty = editor.dirty || access.dirty;
	const close = async () => {
		if (saving || question) { return false; }
		if (dirty && !await ask({kind: "discard", name: edit?.name ?? dialog?.name ?? ""})) { return false; }
		editor.set(undefined);
		access.set(undefined);
		clear();
		return true;
	};
	useCommandLeave(leave, active && Boolean(edit || dialog), dirty, close);
	return close;
}

function useSelection({commands}: Data, draft: Editor["edit"]) {
	const [selected, setSelected] = useState("");
	const names = Object.keys(commands ?? {}).sort((a, b) => a.localeCompare(b));
	const fallback = names.includes(selected) ? selected : names[0] ?? "";
	// The saved list may lose this command while its draft is still open.
	const name = draft?.isNew ? "" : draft?.name ?? fallback;
	const current = names.includes(name) ? commands?.[name] : undefined;
	return {name, names, current, setSelected};
}

export function CommandsTab({servers, leave, active}: {
	servers: readonly CommandServer[], leave: LeaveCommands, active: boolean,
}) {
	const data = useCommands(active);
	const {commands, loadingError, load, saving, question} = data;
	const [running, setRunning] = useState(false);
	useEffect(() => { if (!active) { setRunning(false); } }, [active]);
	const editor = useCommandDraft(data);
	const {edit} = editor;
	const access = useAccess(data, editor, active);
	const dialog = access.edit;
	const {name, names, current, setSelected} = useSelection(data, edit ?? dialog);
	const maySave = Boolean(useAccount().hasPermission("core.instance.send_rcon"));
	const disabled = !maySave || saving;
	const guilds = useGuilds();
	const {toggle, remove, notice, clear, success, messages} = useSavedCommand(data, editor, name, current);
	const shown = edit?.draft ?? current;
	const stack = useRef<HTMLDivElement>(null);
	const editButton = useRef<HTMLButtonElement>(null);
	const addButton = useRef<HTMLElement | null>(null);
	const focusEditorButton = () => requestAnimationFrame(() => (editButton.current ?? addButton.current)?.focus());
	const close = useLeave(leave, active, data, editor, access, clear);
	const cancel = async () => { if (await close()) { focusEditorButton(); } };
	const submit = async () => {
		const result = edit && !disabled && await editor.submit();
		if (!result) { return; }
		setSelected(edit.name);
		success(`/${edit.name} saved`, result.note);
		focusEditorButton();
	};
	const error = loadingError && <Typography.Text type="danger" role="alert">
		{loadingError} <Button type="link" onClick={load}>Try again</Button>
	</Typography.Text>;
	if (!commands) { return error || <Spin />; }
	const switchControl = shown && <CommandSwitch enabled={shown.enabled} disabled={disabled} onChange={toggle} />;
	const audience = shown && <AccessSummary command={shown} disabled={disabled} onEdit={() => {
		clear();
		access.set(begin(edit?.name ?? name, shown));
	}} />;
	return <div className="cr-dashboard cr-commands" onKeyDown={event => {
		if (event.key === "Escape" && !event.defaultPrevented && edit && !dialog) { void cancel(); }
	}}>
		{error}
		{!maySave && <div className="cr-muted">You need the Send RCON permission to change commands.</div>}
		{notice?.note && <Typography.Text type="warning" role="status">{notice.note}</Typography.Text>}
		{notice?.problem && <Typography.Text type="danger" role="alert">{notice.problem}</Typography.Text>}
		<div className="cr-template-grid">
			<CommandPicker names={names} current={name} commands={commands} disabled={disabled}
				onPick={async next => { if (await close()) { setSelected(next); } }}
				onAdd={async button => {
					if (!await close()) { return; }
					addButton.current = button;
					editor.set(create(guilds.list?.length === 1 ? guilds.list[0].id : ""));
				}} />
			<div ref={stack} tabIndex={-1} className="cr-template-stack cr-command-stack">
				{edit && <CommandEditor draft={{name: edit.name, command: edit.draft}} creating={edit.isNew}
					example={!names.includes("online")} saving={disabled} servers={servers} toggle={switchControl}
					problem={!dialog && <CommandConflict edit={edit} servers={servers} />}
					onChange={editor.change} onSave={submit} onCancel={cancel}>
					{audience}
				</CommandEditor>}
				{current && !edit && <Summary name={name} command={current} servers={servers} toggle={switchControl}
					editButton={editButton} disabled={disabled} onRun={() => setRunning(true)}
					onEdit={() => { clear(); editor.set(begin(name, current)); }}
					onDelete={async () => {
						if (!await remove()) { return; }
						setSelected("");
						requestAnimationFrame(() => (stack.current?.querySelector("h2") ?? stack.current)?.focus());
					}}>
					{audience}
				</Summary>}
				{!shown && !dialog && <section className="cr-panel">No commands yet.</section>}
			</div>
		</div>
		{current && !edit && <RunDialog key={name} open={running} name={name} command={current}
			onClose={() => setRunning(false)}
			servers={servers.filter(server => current.servers.includes(server.id))} />}
		<AccessDialog dialog={dialog && {
			name: dialog.name, original: accessOf(base(dialog)), value: accessOf(dialog.draft),
			editing: Boolean(edit), saving: disabled, problem: <CommandConflict edit={dialog} servers={servers} />,
			onChange: value => access.change({name: dialog.name, command: {...dialog.draft, ...value}}),
			onCancel: access.cancel,
			async onSave() {
				const result = !disabled && await access.grant();
				if (!result) { return; }
				setSelected(dialog.name);
				success(`Access saved for /${dialog.name}`, result.note);
			},
		}} />
		<CommandQuestion question={question} />
		{messages}
	</div>;
}
