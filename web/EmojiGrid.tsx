import {useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent} from "react";
import {SearchOutlined} from "@ant-design/icons";
import {Spin, Tooltip} from "antd";
import {ICON_CAPACITY, type IconReport, type ReportRow} from "../lib/iconReport.js";
import {
	addable, additionsOf, categoryNames, imageOf, keyOf, normalized, removable, unlinkedMatch, type Group,
} from "./emojiCatalog.js";
import {gridTabs, type GridTab, type EmojiLayout} from "./emojiLayout.js";
import {Sprite} from "./GraphicsThumbnails.js";
import {useSlotPreview} from "./useSlotPreview.js";
import type {Props} from "./IconRegistry.js";
import "./EmojiGrid.css";

type GridProps = Props & {report: IconReport; layout: EmojiLayout};
type Action = "add" | "remove";

// Mouse presses stage immediately. Keyboard and assistive clicks have no preceding mouse down.
function press(run: () => void) {
	return {
		onMouseDown(event: MouseEvent<HTMLButtonElement>) {
			if (event.button === 0 && !event.currentTarget.disabled) { run(); }
		},
		onClick(event: MouseEvent<HTMLButtonElement>) {
			if (event.detail === 0) { run(); }
		},
	};
}

function action(row: ReportRow, props: Props): Action | undefined {
	if (addable(row)) { return props.sync ? "add" : undefined; }
	if (props.remove && removable(row)) { return "remove"; }
}

function matches(group: Group, search: string) {
	return !search || group.members.some(row => !unlinkedMatch(group.row, row)
		&& [row.id, row.label, row.emojiName || ""].some(value => normalized(value).includes(search)));
}

function cells(tab: GridTab | undefined, columns: number) {
	const result: (Group | null)[] = [];
	for (const line of tab?.rows ?? []) {
		result.push(...line);
		while (result.length % columns) { result.push(null); }
	}
	while (result.length < columns * 7) { result.push(null); }
	return result;
}

function useDimensions() {
	const tray = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	useLayoutEffect(() => {
		const node = tray.current!;
		const update = () => setWidth(node.clientWidth);
		const observer = new ResizeObserver(update);
		observer.observe(node);
		update();
		return () => observer.disconnect();
	}, []);
	// Keep tiles legible on phones and leave room for Apply on wide, short screens.
	const columns = Math.max(1, Math.min(Math.floor(width / 46), Math.max(14, Math.ceil(width / 60))));
	return {tray, columns, pitch: width / columns};
}

function trayStyle(columns: number, pitch: number) {
	return {
		height: pitch * 7 || 336, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
		gridAutoRows: `${pitch || 48}px`,
	};
}

/** Reserve the same space as the stock menu without implying any slots are available. */
export function LoadingEmojiGrid() {
	const {tray, columns, pitch} = useDimensions();
	return <div className="ir"><div className="eg">
		<div className="eg-frame">
			<div className="eg-search eg-loading" role="status"><Spin size="small" />Loading emojis…</div>
			<div className="eg-tabs" aria-hidden>
				{Array.from({length: 10}, (_, i) => <span className="eg-empty" key={i} />)}
			</div>
			<div className="eg-well" aria-hidden>
				<div className="eg-tray" ref={tray} style={trayStyle(columns, pitch)}>
					{cells(undefined, columns).map((_, i) => <span className="eg-empty" key={i} />)}
				</div>
			</div>
		</div>
	</div></div>;
}

function status(row: ReportRow, selected: boolean) {
	if (row.conflict) { return "Conflict"; }
	if (selected) { return addable(row) ? "Adding" : "Removing"; }
	if (row.state === "changed") { return "Changed"; }
	if (row.state === "unknown") { return "Unknown"; }
	return addable(row) ? "Available" : "On Discord";
}

function Tile({group, selected, toggle, disabled, linked, loading}: {
	group: Group; selected: boolean; toggle(): void; disabled: boolean; linked?: ReportRow[]; loading?: boolean;
}) {
	const {row} = group;
	const state = loading ? "Loading" : status(row, selected);
	const label = `${row.label} · ${state}`;
	const details = loading ? label : <div className="eg-tip">
		<strong>{label}</strong>
		{row.emojiName && <div>:{row.emojiName}:</div>}
		{row.removal && <div>{row.removal.entries} linked across {row.removal.packs}
			{row.removal.packs === 1 ? " pack" : " packs"}</div>}
		{linked?.map(entry => <div key={keyOf(entry)}>{entry.label} · {categoryNames[entry.category]}</div>)}
	</div>;
	return <Tooltip title={details} trigger={["hover", "focus"]} mouseEnterDelay={0.25}>
		<span className="eg-slot"><button type="button" data-state={state} aria-label={label}
			disabled={disabled} aria-pressed={selected} {...press(toggle)}>
			<Sprite row={row} />
		</button></span>
	</Tooltip>;
}

function Categories({tabs, counts, current, select}: {
	tabs: GridTab[]; counts: number[]; current?: GridTab; select(id: string): void;
}) {
	return <div role="group" aria-label="Emoji categories" className="eg-tabs">
		{tabs.map((tab, i) => {
			const count = counts[i];
			const label = `${tab.label} · ${count}${count === 1 ? " emoji" : " emojis"}`;
			if (!count) { return <span className="eg-empty" key={tab.id} />; }
			return <Tooltip key={tab.id} title={label} trigger={["focus", "hover"]}>
				<button aria-label={label} aria-pressed={current === tab} {...press(() => select(tab.id))}>
					<img alt="" src={`data:image/png;base64,${tab.png}`} />
				</button>
			</Tooltip>;
		})}
	</div>;
}

function byEmoji(rows: ReportRow[]) {
	const links = new Map<string, ReportRow[]>();
	for (const row of rows) {
		if (!row.emojiId) { continue; }
		const list = links.get(row.emojiId) ?? [];
		list.push(row);
		links.set(row.emojiId, list);
	}
	return links;
}

function selection(props: GridProps, items: Group[], selected: Set<string>) {
	const picked = items.filter(g => selected.has(keyOf(g.row)) && action(g.row, props));
	const additions = picked.filter(g => addable(g.row));
	const add = additionsOf(additions);
	const remove = [...new Map(picked.filter(g => !addable(g.row)).map(g => [g.row.emojiId, g.row])).values()];
	const slots = new Set(additions.filter(g => !g.row.reusable).map(g => imageOf(g.row))).size;
	const remaining = props.report.remaining;
	let error = "";
	if (add.length > ICON_CAPACITY) { error = "Too many linked entries. Select fewer icons."; }
	if (typeof remaining === "number" && slots > remaining) {
		const needed = slots - remaining;
		const help = remove.length ? "Apply removals separately first." : "Select fewer emojis or free up space.";
		error = `Need ${needed} more slot${needed === 1 ? "" : "s"}. ${help}`;
	}
	return {add, remove, picked, adding: additions.length, error, delta: slots - remove.length};
}

function useGrid(props: GridProps) {
	const {report, layout, query, onSlotChange} = props;
	const tabs = useMemo(() => gridTabs(report, layout), [report, layout]);
	const links = useMemo(() => byEmoji(report.rows), [report.rows]);
	const items = useMemo(() => tabs.flatMap(tab => tab.rows.flat()), [tabs]);
	const [category, select] = useState("");
	const [selected, choose] = useState(() => new Set<string>());
	const search = normalized(query);
	const hits = useMemo(() => new Set(items.filter(g => matches(g, search))), [items, search]);
	const counts = tabs.map(tab => tab.rows.flat().filter(g => hits.has(g)).length);
	const current = tabs.find((tab, i) => tab.id === category && counts[i]) ?? tabs.find((_, i) => counts[i]);
	const visible = current?.rows.flat().filter(g => hits.has(g)) ?? [];
	const data = selection(props, items, selected);
	useSlotPreview(onSlotChange, data.delta);
	if ((props.loading || (props.active && !props.tokenDraft)) && data.picked.length !== selected.size) {
		choose(new Set(data.picked.map(g => keyOf(g.row))));
	}
	const {tray, pitch, columns} = useDimensions();
	const slots = useMemo(() => cells(current, columns), [current, columns]);
	const first = slots.findIndex(g => g && hits.has(g));
	useLayoutEffect(() => {
		const offset = Math.floor(first / columns);
		tray.current!.scrollTop = offset >= 7 ? offset * pitch : 0;
	}, [current?.id, search, first, columns, pitch, tray]);
	return {tabs, counts, current, select, links, hits, visible, selected, choose, data, tray, slots, pitch, columns};
}

function GridActions({props, model, change, apply, reasonId}: {
	reasonId?: string;
	props: GridProps; model: ReturnType<typeof useGrid>; change(keys: Set<string>): void; apply(): void;
}) {
	const {data, selected, visible} = model;
	const {feedback, progress} = props;
	const removalStatus = useRef<HTMLSpanElement>(null);
	useLayoutEffect(() => { removalStatus.current?.focus(); }, [progress.total]);
	const blocked = props.busy || props.tokenDraft || !props.active;
	function batch(kind: Action, label: string) {
		const next = new Set(selected);
		let changed = false;
		for (const {row} of visible) {
			const key = keyOf(row);
			const intent = action(row, props);
			if (intent === kind && !selected.has(key)) {
				next.add(key);
				changed = true;
			} else if (kind === "remove" && intent === "add" && next.delete(key)) {
				changed = true;
			}
		}
		return <button disabled={blocked || !changed}
			title="Matching icons in this category" {...press(() => change(next))}>
			{label}
		</button>;
	}
	if (feedback.upload) { return feedback.upload; }
	if (progress.total > 0) {
		return <div className="ir-bar">
			<span role="status" ref={removalStatus} tabIndex={-1}>
				Removed {progress.completed} of {progress.total}
			</span>
			<progress aria-label="Removal progress" value={progress.completed} max={progress.total} />
			<button disabled={progress.stopping} onClick={progress.stop}>
				{progress.stopping ? "Stopping…" : "Stop after current emoji"}
			</button>
		</div>;
	}
	if (props.loading) { return <small role="status">Loading emojis for {props.name}…</small>; }
	if (props.busy) { return <small role="status">Preparing changes…</small>; }
	if (!props.sync && !props.remove) { return <small>Read only</small>; }
	return <div className="eg-actions">
		{props.sync && batch("add", "Add all")}
		{props.remove && batch("remove", "Remove all")}
		<button className="ir-link" disabled={blocked || !selected.size}
			{...press(() => change(new Set()))}>Clear</button>
		<button className="ir-primary" disabled={blocked || !data.picked.length || Boolean(data.error)}
			aria-describedby={reasonId} onClick={apply}>Apply</button>
	</div>;
}

export function EmojiGrid(props: GridProps) {
	const model = useGrid(props);
	const {feedback, progress} = props;
	const {tabs, counts, current, select, links, hits, selected, choose, data, tray, slots, pitch, columns} = model;
	const [error, setError] = useState("");
	const reasonId = useId();
	const reason = error || data.error;
	if (props.loading && error) { setError(""); }
	function change(next: Set<string>) {
		setError("");
		feedback.clear();
		choose(next);
	}
	function toggle(key: string) {
		const next = new Set(selected);
		if (!next.delete(key)) { next.add(key); }
		change(next);
	}
	async function apply() {
		if (props.busy || !props.active || props.tokenDraft || data.error) { return; }
		const failure = await props.applyGrid(data.add, data.remove);
		if (failure) { setError(failure); }
	}
	return <div className="eg">
		<div className="eg-frame">
			<label className="eg-search"><SearchOutlined aria-hidden />
				<input type="search" aria-label="Search emojis" placeholder="Search all emojis" value={props.query}
					onChange={event => props.setQuery(event.target.value)} />
			</label>
			<Categories tabs={tabs} counts={counts} current={current} select={select} />
			<div className="eg-well">
				<div className="eg-tray" ref={tray} role="group" aria-label={current?.label ?? "Emoji slots"}
					style={trayStyle(columns, pitch)}>
					{slots.map((g, i) => {
						if (!g || !hits.has(g)) { return <span key={i} className="eg-empty" />; }
						const key = keyOf(g.row);
						return <Tile key={key} group={g} loading={props.loading} linked={links.get(g.row.emojiId ?? "")}
							selected={selected.has(key)} toggle={() => toggle(key)}
							disabled={props.busy || props.tokenDraft || !props.active || !action(g.row, props)} />;
					})}
				</div>
				{!current && <span role="status" className="eg-none">No matching emojis</span>}
			</div>
		</div>
		<div className="eg-bottom">
			<div className="eg-key">{["On Discord", "Available", "Adding", "Removing"].map(label => (
				<span key={label}><i data-state={label} />{label}</span>
			))}</div>
			{feedback.result || (!feedback.upload && !progress.total && <div className="eg-summary" role="status">
				{data.picked.length > 0 && <>
					<strong>{data.picked.length} selected</strong>
					<span>{data.adding} to add<span className="eg-removing">{data.remove.length} to remove</span></span>
				</>}
			</div>)}
			<GridActions props={props} model={model} change={change} apply={apply}
				reasonId={reason ? reasonId : undefined} />
			{reason && <div id={reasonId} role="alert">{reason}</div>}
		</div>
	</div>;
}
