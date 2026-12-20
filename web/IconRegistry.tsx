import {createContext, useContext, useEffect, useState, type CSSProperties} from "react";
import {GraphicsSprite, IconPlaceholder, ThumbnailContext} from "./GraphicsThumbnails.js";
import type {IconReview} from "../index.js";
import {
	iconSource, ICON_CAPACITY, type IconReport, type IconState, type ReportRow as IconRow,
} from "../lib/iconReport.js";
import "./IconRegistry.css";

type Badge = IconReport["qualities"][number];
type ReportRow = IconRow & {badge?: Badge};

const states: Record<IconState, string> = {
	new: "New", unchanged: "Synced", changed: "Changed", missing: "Missing",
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
	manage?: {
		plan(rows: ReportRow[]): Promise<IconReview>;
		apply(review: IconReview): Promise<void>;
	};
	demo?: boolean;
}

const SheetReady = createContext(false);

function Sprite({row}: {row: ReportRow}) {
	const observe = useContext(ThumbnailContext);
	const ready = useContext(SheetReady);
	if (observe && row.state !== "unused" && row.state !== "unavailable") {
		return <GraphicsSprite key={row.quality ?? ""} row={row} observe={observe} />;
	}
	if (!ready || row.state === "unavailable" || row.x === undefined || row.y === undefined) {
		return <IconPlaceholder />;
	}
	return <span aria-hidden className="ir-sprite" style={{backgroundPosition: `-${row.x}px -${row.y}px`}}>
		{row.badge && <span className="ir-badge"
			style={{backgroundPosition: `-${row.badge.x}px -${row.badge.y}px`}} />}
	</span>;
}

function Catalog({rows, selected, choose, busy, filter, setFilter, query, setQuery}: {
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
			<span aria-live="polite">{number(selected.size)} selected</span>
		</div>}
		<div className="ir-list" role="group" aria-label="Exported icons" key={filter + query}>
			{visible.map(row => <label key={keyOf(row)} className={selected.has(keyOf(row)) ? "ir-picked" : ""}>
				{choose && <input type="checkbox" checked={selected.has(keyOf(row))} aria-label={row.label}
					disabled={busy || !selectable(row)} onChange={() => toggle(keyOf(row))} />}
				<Sprite row={row} />
				<span>{row.label}
					<small>{row.category} / {row.id}{row.badge && ` · ${row.badge.label}`}</small>
				</span>
				<span className={`ir-state ir-${row.state}`}>
					{row.emojiId && <img loading="lazy" width="24" height="24" referrerPolicy="no-referrer"
						alt="Discord" title={`Discord emoji ${row.emojiId}`}
						src={`https://cdn.discordapp.com/emojis/${row.emojiId}.png?size=32`} />}
					{row.conflict ? "Conflict" : states[row.state]}
				</span>
			</label>)}
			{!visible.length && <p>No matching icons</p>}
		</div>
	</section>;
}

function Approval({review, rows, busy, tokenDraft, back, confirm, demo}: {
	review: IconReview; rows: ReportRow[]; busy: boolean; tokenDraft?: boolean;
	back(): void; confirm(): void; demo?: boolean;
}) {
	const blocked = review.rows.filter(r => r.action === "conflict" || r.action === "unavailable").length;
	const reuse = review.rows.filter(r => r.action === "reuse").length;
	const free = review.remaining - review.creates;
	const scope = review.serverId ? "server" : "app";
	const destination = review.serverId
		? `Server ${review.serverName} (${review.serverId})` : `Application ${review.applicationId}`;
	const note = demo ? "This simulation only changes this page." : "Uploads persist on the Discord application.";
	const uploads = `${review.creates} ${review.creates === 1 ? "upload" : "uploads"}`;
	const slots = `${scope} emoji ${Math.abs(free) === 1 ? "slot" : "slots"}`;
	const confirmLabel = demo ? "Simulate sync" : `Confirm sync (${uploads})`;
	const [expired, setExpired] = useState(false);
	useEffect(() => {
		if (demo) { return; }
		const timeout = window.setTimeout(() => setExpired(true), Math.max(0, review.expires - Date.now()));
		return () => window.clearTimeout(timeout);
	}, [review.expires, demo]);
	return <section>
		<strong>Review selection · {number(rows.length)} {rows.length === 1 ? "entry" : "entries"}</strong>
		<p>{destination} · Pack {review.packId}</p>
		<div className="ir-list">
			{rows.map((row, i) => <div key={keyOf(row)}>
				<Sprite row={row} /><span>{row.label}
					<small>{row.category} / {row.id}{row.badge && ` · ${row.badge.label}`}</small></span>
				<span className="ir-state">{review.rows[i].action}</span>
			</div>)}
		</div>
		<p>{uploads} · {reuse} reused · {blocked} blocked ·{" "}
			{free < 0 ? `Short by ${-free} ${slots}` : `${number(free)} ${slots} left`}</p>
		<p>{review.serverId ? `These emojis will be available to everyone on ${review.serverName}.` : note}</p>
		{expired && !busy && <p role="alert">Review expired. Go back and review your selection again.</p>}
		<div className="ir-line">
			<button disabled={busy} onClick={back}>Back</button>
			<button className="ir-primary" disabled={busy || tokenDraft || expired || free < 0 || blocked > 0}
				onClick={confirm}>
				{review.serverId ? `Add to ${review.serverName} (${review.creates})` : confirmLabel}
			</button>
		</div>
	</section>;
}

/** Only materialize the tier being reviewed. Previously uploaded variants keep their own state. */
function visibleIcons(report: IconReport, badge?: Badge): ReportRow[] {
	const base = report.rows.filter(row => !row.quality);
	if (!badge) { return base; }
	const synced = new Map(report.rows.filter(row => row.quality === badge.id).map(row => [row.id, row]));
	return base.map(row => {
		if (row.category !== "item" || row.state === "unused") { return row; }
		const existing = synced.get(row.id);
		if (existing) { return {...existing, badge}; }
		const initial = report.counts ? "new" : "unknown";
		const available = row.state !== "unavailable";
		return {
			category: row.category, id: row.id, label: row.label, quality: badge.id, badge,
			x: row.x, y: row.y, state: available ? initial : "unavailable", conflict: false,
		};
	});
}

function Selection({report, manage, demo, tokenDraft}: Props) {
	const [filter, setFilter] = useState("all");
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState(new Set<string>());
	function choose(next: Set<string>) {
		setSelected(next);
		if (!next.size && filter === "selected") { setFilter("all"); }
	}
	const [review, setReview] = useState<IconReview>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [tier, setTier] = useState("");
	const badge = report.qualities.find(q => q.id === tier);
	const rows = visibleIcons(report, badge).sort((a, b) => (
		a.category.localeCompare(b.category) || byName.compare(a.label, b.label)
	));
	const picks = rows.filter(row => selected.has(keyOf(row)));
	const tooMany = selected.size > ICON_CAPACITY;
	async function submit() {
		if (!manage || busy || tokenDraft) { return; }
		setBusy(true);
		setError("");
		try {
			if (review) {
				await manage.apply(review);
			} else {
				const plan = await manage.plan(picks);
				if (report.server?.id !== plan.serverId || report.server?.name !== plan.serverName
					|| report.revision !== plan.revision || report.applicationId !== plan.applicationId
					|| report.packId !== plan.packId || plan.rows.length !== picks.length
					|| plan.rows.some((row, i) => row.category !== picks[i].category || row.id !== picks[i].id
						|| row.quality !== picks[i].quality)) {
					throw new Error("Export, bot or selection changed");
				}
				setReview(plan);
			}
		} catch {
			setReview(undefined);
			setError("Couldn’t complete this request. Refresh and review again before retrying.");
		} finally { setBusy(false); }
	}
	return <>
		{!review && report.qualities.length > 0 && <div className="ir-bar">
			<label>Item quality<select value={tier} disabled={busy || selected.size > 0}
				onChange={e => setTier(e.target.value)}>
				<option value="">Base icons</option>
				{report.qualities.map(q => <option key={q.id} value={q.id}>{q.label}</option>)}
			</select></label>
			<small>{selected.size ? "Clear to change quality." : "One slot per unique image."}</small>
		</div>}
		{review && manage ? <Approval review={review} rows={picks} busy={busy} demo={demo} tokenDraft={tokenDraft}
			back={() => setReview(undefined)} confirm={submit} />
			: <Catalog rows={rows} selected={selected} filter={filter} setFilter={setFilter}
				query={query} setQuery={setQuery} busy={busy} choose={manage ? choose : undefined} />}
		{tooMany && <p role="alert">Review up to {number(ICON_CAPACITY)} entries at a time.
			{" "}Deselect some icons to continue.</p>}
		{manage && !review && <div className="ir-line ir-actions">
			<button disabled={!selected.size || busy} onClick={() => choose(new Set())}>Clear selection</button>
			<button className="ir-primary" disabled={!selected.size || busy || tooMany || tokenDraft}
				onClick={submit}>Review selection</button>
		</div>}
		{!manage && <small>Read only</small>}
		{busy && <p role="status">{review ? "Syncing icons…" : "Checking inventory…"}</p>}
		{error && <p role="alert">{error}</p>}
	</>;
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
			<strong>{r.packName ?? "Unknown pack"}</strong>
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
