import {useLayoutEffect, useRef, useState} from "react";
import {PlusOutlined, SearchOutlined} from "@ant-design/icons";
import {Button, Input} from "antd";
import {MAX_COMMANDS, type Commands} from "../lib/discordCommands.js";

/** The two pickers share a selection, also when the dashboard sidebar changes width. */
export function CommandPicker({commands, names, current, disabled, onPick, onAdd}: {
	commands: Commands, names: string[], current: string, disabled: boolean,
	onPick(name: string): void, onAdd(button: HTMLElement): void,
}) {
	const [query, setQuery] = useState("");
	const deleted = current !== "" && !names.includes(current);
	const list = useRef<HTMLDivElement>(null);
	// The deleted draft moves to the top. The list may be hidden behind the compact picker until resize.
	useLayoutEffect(() => {
		const panel = list.current!;
		const observer = new ResizeObserver(() => {
			const row = panel.querySelector("[aria-current]")?.getBoundingClientRect();
			if (!row) { return; }
			const {top, bottom} = panel.getBoundingClientRect();
			if (row.top < top) { panel.scrollTop += row.top - top; }
			if (row.bottom > bottom) { panel.scrollTop += row.bottom - bottom; }
		});
		observer.observe(panel);
		return () => observer.disconnect();
	}, [current, deleted]);
	const search = names.length > 10;
	const matches = names.filter(name => !search || `/${name} ${commands[name].description}`
		.toLowerCase().includes(query.trim().toLowerCase()));
	const pick = (name: string) => { setQuery(""); onPick(name); };
	const add = <Button type="primary" icon={<PlusOutlined aria-hidden />}
		disabled={disabled || names.length >= MAX_COMMANDS}
		onClick={event => { setQuery(""); onAdd(event.currentTarget); }}>Add command</Button>;
	const count = names.length >= MAX_COMMANDS - 5
		&& <div className="cr-muted">{names.length} of {MAX_COMMANDS} commands</div>;
	return <>
		<aside className="cr-panel cr-template-picker cr-command-picker" aria-label="Commands">
			{add}{count}
			{search && <Input type="search" allowClear placeholder="Search commands" aria-label="Search commands"
				prefix={<SearchOutlined />} value={query} onChange={event => setQuery(event.target.value)}
				onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); } }}
				onPressEnter={() => { if (matches.length === 1) { pick(matches[0]); } }} />}
			<div ref={list}>
				{deleted && <button type="button" disabled aria-current="true">
					<span>/{current}</span><small className="cr-muted">Deleted</small>
				</button>}
				{matches.map(name => <button type="button" key={name} onClick={() => pick(name)}
					aria-current={current === name || undefined}>
					<span>/{name}</span>{!commands[name].enabled && <small className="cr-muted">Off</small>}
				</button>)}
				{!matches.length && names.length > 0 && <p className="cr-muted">No matching commands.</p>}
			</div>
		</aside>
		<div className="cr-command-compact">
			<select className="cr-template-compact" aria-label="Choose a command" value={current}
				disabled={!names.length} onChange={event => pick(event.target.value)}>
				{!current && <option value="" disabled>New command</option>}
				{deleted && <option value={current} disabled>/{current} · Deleted</option>}
				{names.map(name => <option key={name} value={name}>
					/{name}{!commands[name].enabled && " · Off"}
				</option>)}
			</select>
			{add}{count}
		</div>
	</>;
}
