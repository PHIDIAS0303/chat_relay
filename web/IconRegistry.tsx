import {createContext, useContext, useEffect, useState, type CSSProperties} from "react";
import {GraphicsSprite, IconPlaceholder, ThumbnailContext} from "./GraphicsThumbnails.js";
import {Link, useAccount} from "@clusterio/web_ui";
import {CheckCircleFilled, ExportOutlined} from "@ant-design/icons";
import {
	iconSource, ICON_CAPACITY, type IconReport, type IconState, type ReportRow,
} from "../lib/iconReport.js";
import "./IconRegistry.css";

const states: Record<IconState, string> = {
	new: "Unsynced", unchanged: "Synced", changed: "Changed", missing: "Missing",
	unused: "Unused", unavailable: "No image", unknown: "Unknown",
};
const keyOf = (row: ReportRow) => `${row.category}:${row.id}`;
const selectable = (row: ReportRow) => !row.conflict && ["new", "changed", "missing"].includes(row.state);
const categories = {item: "Items", "space-location": "Planets & locations"};
const number = (value?: number | null) => value?.toLocaleString() ?? "Unknown";
const byName = new Intl.Collator(undefined, {numeric: true});

interface Props {
	report: IconReport;
	sheetUrl?: string;
	tokenDraft?: boolean;
	name: string;
	query: string;
	setQuery(text: string): void;
	busy: boolean;
	sync?(rows: ReportRow[]): Promise<string | undefined>;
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

function Catalog({rows, selected, choose, busy, filter, setFilter, query, setQuery, actions}: {
	actions: React.ReactNode;
	rows: ReportRow[]; selected: Set<string>; choose?: (ids: Set<string>) => void;
	filter: string; setFilter(value: string): void; busy: boolean;
	query: string; setQuery(value: string): void;
}) {
	const search = query.trim().toLowerCase();
	const visible = rows.filter(row => {
		if (filter === "selected") { return selected.has(keyOf(row)); }
		if (filter !== "all" && row.state !== filter && row.category !== filter) { return false; }
		return `${row.label} ${row.id}`.toLowerCase().includes(search);
	});
	const matches = visible.filter(selectable).map(keyOf);
	const checked = matches.filter(id => selected.has(id)).length;
	const all = checked > 0 && checked === matches.length;
	function toggleMatches() {
		const next = new Set(selected);
		for (const id of matches) {
			if (all) { next.delete(id); } else { next.add(id); }
		}
		choose?.(next);
	}
	function toggle(key: string) {
		const next = new Set(selected);
		if (!next.delete(key)) { next.add(key); }
		choose?.(next);
	}
	return <section>
		<div className="ir-toolbar">
			<input type="search" aria-label="Search icons" placeholder="Search icons" title="Search name or prototype"
				value={query} onChange={e => {
					setQuery(e.target.value);
					if (filter === "selected") { setFilter("all"); }
				}} />
			<select aria-label="Filter icons" value={filter} onChange={e => {
				setFilter(e.target.value);
				if (e.target.value === "selected") { setQuery(""); }
			}}>
				<option value="all">All icons</option>
				{choose && <option value="selected" disabled={!selected.size}>Selected</option>}
				{Object.entries(categories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
				{Object.entries(states).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
			</select>
		</div>
		{choose && <div className="ir-line ir-selection">
			<label>
				<input type="checkbox" checked={all} disabled={busy || !matches.length}
					ref={box => { if (box) { box.indeterminate = checked > 0 && !all; } }}
					onChange={toggleMatches} />
				{all ? "Deselect all matching" : "Select all matching"} ({number(matches.length)})
			</label>
			<div className="ir-line ir-actions">
				<span aria-live="polite">{number(selected.size)} selected</span>{actions}
			</div>
		</div>}
		<div className="ir-list" role="group" aria-label="Exported icons" key={filter + query}>
			{visible.map(row => <label key={keyOf(row)} className={selected.has(keyOf(row)) ? "ir-picked" : ""}>
				{choose && <input type="checkbox" checked={selected.has(keyOf(row))} aria-label={row.label}
					disabled={busy || !selectable(row)} onChange={() => toggle(keyOf(row))} />}
				<Sprite row={row} />
				<span>{row.label}
					<small>{row.category} / {row.id}</small>
				</span>
				{(row.conflict || row.state !== "new") && <span className={`ir-state ir-${row.state}`}>
					{row.state === "unchanged" && !row.conflict && <CheckCircleFilled aria-hidden />}
					{row.conflict ? "Conflict" : states[row.state]}
				</span>}
			</label>)}
			{!visible.length && <p>No matching icons</p>}
		</div>
	</section>;
}

function Selection({report, sync, name, busy, tokenDraft, query, setQuery}: Props) {
	const [filter, setFilter] = useState("all");
	const [selected, setSelected] = useState(new Set<string>());
	const [error, setError] = useState("");
	function choose(next: Set<string>) {
		setSelected(next);
		setError("");
		if (!next.size && filter === "selected") { setFilter("all"); }
	}
	const rows = report.rows.filter(row => !row.quality && row.category !== "quality").sort((a, b) => (
		a.category.localeCompare(b.category) || byName.compare(a.label, b.label)
	));
	const tooMany = selected.size > ICON_CAPACITY;
	const submit = async () => {
		if (!sync || busy || tokenDraft || tooMany || !selected.size) { return; }
		setError("");
		const failure = await sync(rows.filter(row => selected.has(keyOf(row))));
		if (failure) { setError(failure); }
	};
	const action = selected.size ? `Sync ${number(selected.size)} to ${name}` : "Sync selected";
	const actions = sync && <>
		{selected.size > 0 && <button disabled={busy} onClick={() => choose(new Set())}>Clear selection</button>}
		<button className="ir-primary" disabled={!selected.size || busy || tooMany || tokenDraft} onClick={submit}>
			{busy ? "Checking…" : action}
		</button>
	</>;
	return <>
		{tooMany && <p role="alert">Sync up to {number(ICON_CAPACITY)} entries at a time.
			{" "}Deselect some icons to continue.</p>}
		{error && <p role="alert">{error}</p>}
		<Catalog rows={rows} selected={selected} filter={filter} setFilter={setFilter} actions={actions}
			query={query} setQuery={setQuery} busy={busy} choose={sync ? choose : undefined} />
		{!sync && <small>Read only</small>}
	</>;
}

function PackLink({report}: {report: IconReport}) {
	const account = useAccount();
	const name = report.packName || (report.packId === null ? "Unknown pack" : `#${report.packId}`);
	return <span className="ir-pack">Mod pack{" "}
		{report.packId !== null && account.hasPermission("core.mod_pack.subscribe")
			? <Link to={`/mods/mod-packs/${report.packId}/view`} target="_blank" rel="noopener noreferrer">
				{name} <ExportOutlined aria-hidden />
			</Link> : <strong>{name}</strong>}
	</span>;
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
	return <div className="ir" style={{"--ir-sheet": sheetUrl ? `url("${sheetUrl}")` : "none"} as CSSProperties}>
		<div className="ir-line">
			<PackLink report={r} />
			<small>{iconSource(r, r.exportedAt && new Date(r.exportedAt).toLocaleDateString())}</small>
		</div>
		<div className="ir-stats">
			<div>{number(r.usable)}<small>Usable entries</small></div>
			<div>{number(r.unique)}<small>Unique images</small></div>
			<div>{number(r.counts?.unchanged)}<small>Synced entries</small></div>
			<div><span>{number(r.remaining)}</span>
				<span className="ir-limit"> / {number(r.server?.capacity ?? ICON_CAPACITY)}</span>
				<small>Free {r.server ? "server" : "app"} emoji slots</small>
			</div>
		</div>
		{r.steps.map(step => <p role="alert" key={step}>{step}</p>)}
		{r.rows.length > 0 && <SheetReady.Provider value={Boolean(loaded && loaded === sheetUrl)}>
			<Selection {...props} />
		</SheetReady.Provider>}
		<div className="ir-line ir-footer">
			<small>{r.server ? `Server ${r.server.id}` : `Application ${r.applicationId ?? "unknown"}`}</small>
			<small>Checked {new Date(r.checkedAt).toLocaleTimeString()}</small>
		</div>
	</div>;
}
