import {useLayoutEffect, useRef, useState} from "react";
import {Modal} from "antd";
import {categoryNames, keyOf} from "./emojiCatalog.js";
import type {ReportRow} from "../lib/iconReport.js";

export function removalLabel(count: number, server: boolean) {
	return `Remove ${count.toLocaleString()} ${server ? "server" : "app"} ${count === 1 ? "emoji" : "emojis"}`;
}

interface Matches {
	scope: string; visible?: number; matches: string[]; selected: Set<string>;
	choose(next: Set<string>): void; busy: boolean;
}

export function matchSelection({matches, visible = matches.length, selected, choose, busy, scope}: Matches) {
	const checked = matches.filter(id => selected.has(id)).length;
	const all = checked > 0 && checked === matches.length;
	function toggleMatches() {
		const next = new Set(selected);
		for (const id of matches) {
			if (all) { next.delete(id); } else { next.add(id); }
		}
		choose(next);
	}
	const hidden = selected.size - checked;
	const count = visible === matches.length ? visible.toLocaleString()
		: `${matches.length.toLocaleString()} of ${visible.toLocaleString()} selectable`;
	const action = all ? "Deselect all matching" : "Select all matching";
	const label = matches.length || !visible ? `${action} ${scope} emojis (${count})`
		: `${visible.toLocaleString()} ${visible === 1 ? "match" : "matches"} · No bulk actions`;
	const checkbox = <input type="checkbox" aria-label={label} title={label} checked={all}
		disabled={busy || !matches.length} ref={box => { if (box) { box.indeterminate = checked > 0 && !all; } }}
		onChange={toggleMatches} />;
	return {checkbox, label, hidden, count, toggleMatches};
}

export function SelectionBar(props: Matches & {
	review(): void; only: boolean; children: React.ReactNode; impact?: React.ReactNode;
}) {
	const {matches, selected, busy, choose, children, review, only, scope, impact} = props;
	const {checkbox, label, hidden, count, toggleMatches} = matchSelection(props);
	return <div className={`ir-line ir-selection${selected.size ? " ir-active" : ""}`}>
		{scope !== "Factorio" && <label>{checkbox}{label}</label>}
		{scope === "Factorio" && !selected.size && <div className="ir-line">
			<span>{matches.length ? count : label}{matches.length === props.visible && matches.length > 0
				&& (matches.length === 1 ? " emoji" : " emojis")}</span>
			{matches.length > 0 && <button className="ir-link" disabled={busy} onClick={toggleMatches}>
				Select all matching
			</button>}
		</div>}
		{selected.size > 0 && <div className="ir-line ir-summary">
			<button className="ir-link" aria-pressed={only}
				disabled={busy} onClick={review} title="Show selected emojis">
				{only ? "Back to list" : <><span>{selected.size.toLocaleString()} selected</span>
					{hidden > 0 && ` · ${hidden} hidden`}</>}
			</button>
			{impact && <span className="ir-impact">{impact}</span>}
		</div>}
		<div className="ir-line ir-actions">
			{selected.size > 0 && <button className="ir-link" disabled={busy}
				onClick={() => choose(new Set())}>Clear selection</button>}
			{children}
		</div>
	</div>;
}

// Keep one guarded DELETE in flight. Leaving the destination or losing access abandons the rest.
export function useRemovalQueue(enabled: boolean, scope: unknown) {
	const current = useRef<AbortController | null>(null);
	const [total, setTotal] = useState(0);
	const [completed, setCompleted] = useState(0);
	const [stopping, setStopping] = useState(false);
	useLayoutEffect(() => () => current.current?.abort(), [enabled, scope]);
	async function run<T,>(entries: T[], send: (entry: T) => Promise<void>) {
		if (!enabled || current.current || !entries.length) { return; }
		const controller = new AbortController();
		current.current = controller;
		setTotal(entries.length);
		setStopping(false);
		setCompleted(0);
		let count = 0;
		try {
			for (const entry of entries) {
				if (controller.signal.aborted) { break; }
				await send(entry);
				count += 1;
				setCompleted(count);
			}
			return {count, failed: false};
		} catch {
			return {count, failed: true};
		} finally {
			current.current = null;
			setTotal(0);
		}
	}
	return {run, progress: {total, completed, stopping, stop() {
		current.current?.abort();
		setStopping(true);
	}}};
}

export type Progress = ReturnType<typeof useRemovalQueue>["progress"];

export function RemovalDialog({entries, name, server, destinationId, busy, progress, close, confirm}: {
	entries: {
		id: string; name: string; separateQuota?: boolean;
		removal?: {entries: number; packs: number}; linked?: ReportRow[];
	}[];
	name: string; server: boolean; destinationId: string; busy: boolean; progress: Progress;
	close(): void; confirm(): void;
}) {
	const count = entries.length;
	const type = server ? "server" : "app";
	const multiple = count > 1;
	const slots = entries.filter(e => !e.separateQuota).length;
	const stop = busy && multiple;
	const title = multiple ? `Remove ${count} emojis from ${name}?` : `Remove :${entries[0].name}: from ${name}?`;
	return <Modal open title={title} width={460} onOk={confirm}
		onCancel={() => { if (!busy) { close(); } else if (stop) { progress.stop(); } }}
		keyboard={!busy} maskClosable={!busy} closable={!busy}
		okText={multiple ? `Remove ${count} emojis` : "Remove emoji"}
		okButtonProps={{danger: true, disabled: busy, loading: busy}}
		cancelText={stop ? "Stop after current emoji" : "Cancel"}
		cancelButtonProps={{disabled: busy && (!stop || progress.stopping), autoFocus: true}}>
		<div className="cr-dialog">
			<div>This permanently deletes {multiple ? "these emojis" : "this emoji"} from the Discord {type}
				{" "}and frees {slots} {type} emoji {slots === 1 ? "slot" : "slots"}.</div>
			{(multiple || entries[0].removal) && <ul className="ir-removal-list">
				{entries.map(entry => {
					const impact = entry.removal;
					return <li key={entry.id}>{multiple && <strong>:{entry.name}: </strong>}
						{impact && `Used by ${impact.entries} ${impact.entries === 1 ? "entry" : "entries"} across ` +
							`${impact.packs} mod ${impact.packs === 1 ? "pack" : "packs"}`}
						{entry.linked?.length ? <div className="ir-linked">
							<strong>Linked objects in this pack</strong>
							<ul>{entry.linked.map(row => <li key={keyOf(row)} title={row.id}>
								<span>{row.label}</span>
								<span>{categoryNames[row.category]}</span>
							</li>)}</ul>
						</div> : null}
					</li>;
				})}
			</ul>}
			<div>{entries[0].removal
				&& "All linked entries lose their emoji. The Factorio artwork stays in the mod pack. "}
				Older messages may lose the image.</div>
			<small className="cr-muted">{server ? "Server" : "App"} ID {destinationId}</small>
			{stop && <div role="status">{progress.completed} of {count} removed.
				{progress.stopping && " Stopping…"}</div>}
		</div>
	</Modal>;
}
