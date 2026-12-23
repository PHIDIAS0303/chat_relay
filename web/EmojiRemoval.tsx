import {useLayoutEffect, useRef, useState} from "react";
import {Modal} from "antd";

export function removalLabel(count: number, server: boolean) {
	return `Remove ${count.toLocaleString()} ${server ? "server" : "app"} ${count === 1 ? "emoji" : "emojis"}`;
}

export function SelectionBar({
	matches, visible = matches.length, selected, choose, busy, children, review, only, scope,
}: {
	review(): void; only: boolean; scope: string; visible?: number;
	matches: string[]; selected: Set<string>; choose(next: Set<string>): void; busy: boolean; children: React.ReactNode;
}) {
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
	return <div className="ir-line ir-selection">
		<label>
			<input type="checkbox" checked={all} disabled={busy || !matches.length}
				ref={box => { if (box) { box.indeterminate = checked > 0 && !all; } }}
				onChange={toggleMatches} />
			{matches.length || !visible ? `${action} ${scope} emojis (${count})`
				: `${visible.toLocaleString()} ${visible === 1 ? "match" : "matches"} · No bulk actions`}
		</label>
		<div className="ir-line ir-actions">
			{selected.size > 0 && <button className="ir-link" aria-pressed={only}
				disabled={busy} onClick={review} title="Show selected emojis">
				{only ? "Back to list" : <><span>{selected.size.toLocaleString()} selected</span>
					{hidden > 0 && ` · ${hidden} hidden`}</>}
			</button>}
			{selected.size > 0 && <button disabled={busy} onClick={() => choose(new Set())}>Clear selection</button>}
			{children}
		</div>
	</div>;
}

// Keep one guarded DELETE in flight. Leaving the destination or losing access abandons the rest.
export function useRemovalQueue(enabled: boolean, scope: unknown) {
	const current = useRef<AbortController | null>(null);
	const [completed, setCompleted] = useState(0);
	const [stopping, setStopping] = useState(false);
	useLayoutEffect(() => () => current.current?.abort(), [enabled, scope]);
	async function run<T,>(entries: T[], send: (entry: T) => Promise<void>) {
		if (!enabled || current.current || !entries.length) { return; }
		const controller = new AbortController();
		current.current = controller;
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
		}
	}
	return {run, progress: {completed, stopping, stop() {
		current.current?.abort();
		setStopping(true);
	}}};
}

export type Progress = ReturnType<typeof useRemovalQueue>["progress"];

export function RemovalDialog({entries, name, server, destinationId, busy, progress, close, confirm}: {
	entries: {
		id: string; name: string; separateQuota?: boolean; removal?: {entries: number; packs: number}; also?: string[];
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
			{(multiple || entries[0].removal || Boolean(entries[0].also?.length)) && <ul className="ir-removal-list">
				{entries.map(entry => {
					const impact = entry.removal;
					return <li key={entry.id}>{multiple && <strong>:{entry.name}: </strong>}
						{impact && `Used by ${impact.entries} ${impact.entries === 1 ? "entry" : "entries"} across ` +
							`${impact.packs} mod ${impact.packs === 1 ? "pack" : "packs"}`}
						{entry.also?.length ? <div>Also used by {entry.also.join(", ")}</div> : null}</li>;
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
