import {createContext, useContext, useEffect, useState, type CSSProperties} from "react";
import {RemovalDialog, removalLabel, SelectionBar, type Progress} from "./EmojiRemoval.js";
import {OtherEmojis, type OtherEmojiProps} from "./OtherEmojis.js";
import {GraphicsSprite, GraphicsThumbnails, IconPlaceholder, ThumbnailContext} from "./GraphicsThumbnails.js";
import {Link, useAccount} from "@clusterio/web_ui";
import {ExportOutlined, PlusOutlined} from "@ant-design/icons";
import {
	iconSource, ICON_CAPACITY, type IconReport, type IconState, type ReportRow,
} from "../lib/iconReport.js";
import "./IconRegistry.css";

const states: Record<IconState, string> = {
	new: "Not added", unchanged: "On Discord", changed: "Changed", missing: "Missing",
	unused: "Unused", unavailable: "No image", unknown: "Unknown",
};
const keyOf = (row: ReportRow) => `${row.category}:${row.id}`;
const addable = (row: ReportRow) => !row.conflict && ["new", "changed", "missing"].includes(row.state);
const selectable = (row: ReportRow) => addable(row)
	|| Boolean(!row.conflict && row.state === "unchanged" && row.emojiName);
const categories = {item: "Items", "space-location": "Planets & locations"};
const number = (value?: number | null) => value?.toLocaleString() ?? "Unknown";
const byName = new Intl.Collator(undefined, {numeric: true});

interface Props {
	report: IconReport | null;
	other?: OtherEmojiProps;
	filter: string;
	setFilter(value: string): void;
	sheetUrl?: string;
	tokenDraft?: boolean;
	name: string;
	query: string;
	setQuery(text: string): void;
	otherQuery: string;
	setOtherQuery(text: string): void;
	busy: boolean;
	keep?: Set<string>;
	progress: Progress;
	remove?(rows: ReportRow[], keep: Set<string>): Promise<void>;
	sync?(rows: ReportRow[], keep?: Set<string>): Promise<string | undefined>;
}

const SheetReady = createContext(false);

function Sprite({row}: {row: ReportRow}) {
	const observe = useContext(ThumbnailContext);
	const ready = useContext(SheetReady);
	if (observe && row.state !== "unused" && row.state !== "unavailable") {
		return <GraphicsSprite row={row} observe={observe} />;
	}
	if (!ready || row.state === "unavailable" || row.x === undefined || row.y === undefined) {
		return <IconPlaceholder />;
	}
	return <span aria-hidden className="ir-sprite" style={{backgroundPosition: `-${row.x}px -${row.y}px`}} />;
}

function rowStatus(row: ReportRow) {
	if (row.conflict) { return "Conflict"; }
	if (row.state === "unchanged" && row.emojiName) { return <code>:{row.emojiName}:</code>; }
	return states[row.state];
}

function Catalog({rows, selected, choose, busy, filter, query, actions, add, blocked, remove, name,
	server, destinationId, progress}: {
	server: boolean; destinationId: string; progress: Progress;
	remove?: Props["remove"]; name: string;
	actions: React.ReactNode; add?(row: ReportRow): void; blocked: boolean;
	rows: ReportRow[]; selected: Set<string>; choose?: (ids: Set<string>) => void;
	filter: string; busy: boolean; query: string;
}) {
	const [removing, setRemoving] = useState<ReportRow[]>();
	if (removing && (!remove || removing.some(row => !rows.includes(row)))) { setRemoving(undefined); }
	const eligible = rows.filter(row => row.removal && row.emojiId && row.emojiName && row.state === "unchanged"
		&& !row.conflict && selected.has(keyOf(row)));
	const removals = [...new Map(eligible.map(row => [row.emojiId, row])).values()];
	const search = query.trim().toLowerCase();
	const visible = rows.filter(row => {
		if (filter === "selected") { return selected.has(keyOf(row)); }
		if (filter !== "all" && row.state !== filter && row.category !== filter) { return false; }
		return `${row.label} ${row.id} ${row.emojiName ? `:${row.emojiName}:` : ""}`.toLowerCase().includes(search);
	});
	const matches = visible.filter(row => (add ? selectable(row) : Boolean(row.removal))).map(keyOf);
	function toggle(key: string) {
		const next = new Set(selected);
		if (!next.delete(key)) { next.add(key); }
		choose?.(next);
	}
	return <>
		{choose && <SelectionBar matches={matches} selected={selected} choose={choose} busy={busy}>
			{remove && removals.length > 0 && <button className="ir-remove" disabled={busy}
				onClick={() => setRemoving(removals)}>{removalLabel(removals.length, server)}</button>}
			{actions}
		</SelectionBar>}
		<div className="ir-list" role="group" aria-label="Exported icons" key={filter + query}>
			{visible.map(row => <div key={keyOf(row)} className={selected.has(keyOf(row)) ? "ir-picked" : ""}>
				<label>
					{choose && <input type="checkbox" checked={selected.has(keyOf(row))} aria-label={row.label}
						disabled={busy || (add ? !selectable(row) : !row.removal)}
						onChange={() => toggle(keyOf(row))} />}
					<Sprite row={row} />
					<span>{row.label}<small>{row.category} / {row.id}</small></span>
				</label>
				{(row.conflict || row.state !== "new") && <span className={`ir-state ir-${row.state}`}>
					{rowStatus(row)}
				</span>}
				{remove && row.removal && row.state === "unchanged" && !row.conflict && <button
					className="ir-remove" disabled={busy} aria-label={`Remove emoji for ${row.label}`}
					onClick={() => setRemoving([row])}>Remove</button>}
				{add && addable(row) && <button className="ir-add" disabled={busy || blocked}
					aria-label={`Add emoji for ${row.label}`} onClick={() => add(row)}>
					<PlusOutlined aria-hidden /> Add emoji</button>}
			</div>)}
			{!visible.length && <p>No matching icons</p>}
		</div>
		{removing && remove && <RemovalDialog
			entries={removing.map(row => ({id: row.emojiId!, name: row.emojiName!, removal: row.removal}))}
			server={server} destinationId={destinationId} progress={progress} name={name} busy={busy}
			close={() => setRemoving(undefined)} confirm={() => {
				const ids = new Set(removing.map(row => row.emojiId));
				const keep = new Set(rows.filter(row => selected.has(keyOf(row))
					&& !ids.has(row.emojiId)).map(keyOf));
				void remove(removing, keep).finally(() => setRemoving(undefined));
			}} />}
	</>;
}

function Filter({value, busy, change, canSelect, selected, other, hasIcons}: {
	value: string; busy: boolean; change(value: string): void;
	canSelect: boolean; selected: boolean; other?: OtherEmojiProps; hasIcons: boolean;
}) {
	return <select aria-label="Filter icons" value={value} disabled={busy} onChange={e => change(e.target.value)}>
		<option value="all">All icons</option>
		{canSelect && <option value="selected" disabled={!selected}>Selected</option>}
		{other && <option value="other" disabled={other.disabled}>Other emojis</option>}
		{hasIcons && Object.entries({...categories, ...states}).map(([key, label]) => (
			<option key={key} value={key}>{label}</option>
		))}
	</select>;
}

function activeFilter(filter: string, selected: number, other?: OtherEmojiProps) {
	if (filter === "other" && (!other || other.disabled)) { return "all"; }
	if (filter === "selected" && !selected) { return "all"; }
	return filter;
}

function AddSelected({count, server, name, disabled, busy, submit}: {
	count: number; server: boolean; name: string; disabled: boolean; busy: boolean; submit(): void;
}) {
	const destination = server ? "server" : "app";
	const action = count ? `Add ${number(count)} ${destination} ${count === 1 ? "emoji" : "emojis"}` : "Add selected";
	return <button className="ir-primary" disabled={!count || busy || disabled}
		title={`Add to ${name}`} onClick={submit}>{busy ? "Checking…" : action}</button>;
}

function catalogTarget(report: IconReport | null) {
	return {server: Boolean(report?.server), destinationId: report?.server?.id ?? report?.applicationId ?? ""};
}

function Selection({report, sync, remove, progress, name, busy, tokenDraft, query, setQuery, filter, setFilter,
	other, keep, otherQuery, setOtherQuery}: Props) {
	const [selected, setSelected] = useState(() => new Set(
		report?.rows.filter(row => selectable(row) && keep?.has(keyOf(row))).map(keyOf)
	));
	const [error, setError] = useState("");
	const [editing, setEditing] = useState(false);
	const current = activeFilter(filter, selected.size, other);
	const external = current === "other" && other;
	useEffect(() => {
		if (filter === "selected" && !selected.size) { setFilter("all"); }
	}, [filter, selected.size, setFilter]);
	function choose(next: Set<string>) {
		setSelected(next);
		setError("");
		if (!next.size && filter === "selected") { setFilter("all"); }
	}
	const rows = (report?.rows ?? []).filter(row => !row.quality && row.category !== "quality").sort((a, b) => (
		a.category.localeCompare(b.category) || byName.compare(a.label, b.label)
	));
	const additions = rows.filter(row => selected.has(keyOf(row)) && addable(row));
	const tooMany = additions.length > ICON_CAPACITY;
	const submit = async (items: ReportRow[], remaining?: Set<string>) => {
		if (!sync || busy || tokenDraft || items.length > ICON_CAPACITY || !items.length) { return; }
		setError("");
		const failure = await sync(items, remaining);
		if (failure) { setError(failure); }
	};
	function add(row: ReportRow) {
		const remaining = new Set(selected);
		remaining.delete(keyOf(row));
		void submit([row], remaining);
	}
	const target = catalogTarget(report);
	const canSelect = Boolean(sync || remove);
	const actions = sync && (additions.length > 0 || !selected.size) && <AddSelected count={additions.length}
		name={name} busy={busy} server={target.server} disabled={Boolean(tooMany || tokenDraft)}
		submit={() => {
			const remaining = new Set(selected);
			for (const row of additions) { remaining.delete(keyOf(row)); }
			void submit(additions, remaining);
		}} />;
	const searchLabel = external ? "Search emojis" : "Search icons";
	return <section>
		<div className="ir-toolbar">
			<input type="search" aria-label={searchLabel} placeholder={searchLabel}
				disabled={external ? busy || editing : !rows.length}
				value={external ? otherQuery : query} onChange={e => {
					if (external) { setOtherQuery(e.target.value); return; }
					setQuery(e.target.value);
					if (filter === "selected") { setFilter("all"); }
				}} />
			<Filter value={current} busy={busy} canSelect={canSelect} selected={Boolean(selected.size)}
				hasIcons={Boolean(rows.length)} other={other} change={value => {
					setFilter(value);
					if (value === "selected") { setQuery(""); }
					setEditing(false);
				}} />
		</div>
		{external ? <OtherEmojis {...other} key={other.destination} query={otherQuery}
			setQuery={setOtherQuery} onEditing={setEditing} /> : rows.length > 0 && <>
			{tooMany && <p role="alert">Add up to {number(ICON_CAPACITY)} entries at a time.
				{" "}Deselect some icons to continue.</p>}
			{error && <p role="alert">{error}</p>}
			<Catalog {...target}
				progress={progress} rows={rows} name={name} remove={remove} selected={selected} filter={current}
				actions={actions} blocked={Boolean(tokenDraft)}
				add={sync ? add : undefined} query={query} busy={busy} choose={canSelect ? choose : undefined} />
			{!canSelect && <small>Read only</small>}
		</>}
	</section>;
}

function PackLink({report}: {report: Pick<IconReport, "packId" | "packName">}) {
	const account = useAccount();
	const name = report.packName || (report.packId === null ? "Unknown pack" : `#${report.packId}`);
	return <span className="ir-pack">Mod pack{" "}
		{report.packId !== null && account.hasPermission("core.mod_pack.subscribe")
			? <Link to={`/mods/mod-packs/${report.packId}/view`} target="_blank" rel="noopener noreferrer">
				{name} <ExportOutlined aria-hidden />
			</Link> : <strong>{name}</strong>}
	</span>;
}

export function SwitchingInventory({pack, name, server, filter, query, otherQuery, other}:
	Pick<Props, "name" | "filter" | "query" | "otherQuery" | "other"> & {
		pack: Pick<IconReport, "packId" | "packName" | "usable" | "unique">; server: boolean;
	}) {
	const external = filter === "other" && other;
	const label = external ? "Search emojis" : "Search icons";
	return <div className="ir" aria-busy="true">
		<PackLink report={pack} />
		<div className="ir-stats">
			<div>{number(pack.usable)}<small>Usable entries</small></div>
			<div>{number(pack.unique)}<small>Unique images</small></div>
			<div>—<small>On Discord</small></div>
			<div>—<small>Free {server ? "server" : "app"} emoji slots</small></div>
		</div>
		<div className="ir-toolbar">
			<input type="search" aria-label={label} placeholder={label} disabled
				value={external ? otherQuery : query} />
			<Filter value={filter === "selected" ? "all" : filter} busy canSelect={false} selected={false}
				hasIcons other={other} change={() => {}} />
		</div>
		<div className="ir-loading" role="status">Loading emojis for {name}…</div>
	</div>;
}

export function IconRegistry(props: Props) {
	const {report: r, sheetUrl} = props;
	const [loaded, setLoaded] = useState<string>();
	useEffect(() => {
		if (!sheetUrl) { return; }
		const sheet = new Image();
		sheet.onload = () => setLoaded(sheetUrl);
		sheet.src = sheetUrl;
		return () => { sheet.onload = null; };
	}, [sheetUrl]);
	if (!r) { return props.other ? <div className="ir"><Selection {...props} /></div> : null; }
	return <div className="ir" style={{"--ir-sheet": sheetUrl ? `url("${sheetUrl}")` : "none"} as CSSProperties}>
		<div className="ir-line">
			<PackLink report={r} />
			<small>{iconSource(r, r.exportedAt && new Date(r.exportedAt).toLocaleDateString())}</small>
		</div>
		<div className="ir-stats">
			<div>{number(r.usable)}<small>Usable entries</small></div>
			<div>{number(r.unique)}<small>Unique images</small></div>
			<div>{number(r.counts?.unchanged)}<small>On Discord</small></div>
			<div><span>{number(r.remaining)}</span>
				<span className="ir-limit"> / {number(r.server?.capacity ?? ICON_CAPACITY)}</span>
				<small>Free {r.server ? "server" : "app"} emoji slots</small>
			</div>
		</div>
		{r.steps.map(step => <p role="alert" key={step}>{step}</p>)}
		{(r.rows.length > 0 || props.other) && <GraphicsThumbnails report={r}>
			<SheetReady.Provider value={Boolean(loaded && loaded === sheetUrl)}>
				<Selection {...props} />
			</SheetReady.Provider>
		</GraphicsThumbnails>}
		<div className="ir-line ir-footer">
			<small>{props.name}</small>
			<small>Checked {new Date(r.checkedAt).toLocaleTimeString()}</small>
		</div>
	</div>;
}
