import {useEffect, useState, type CSSProperties} from "react";
import type {IconReview} from "../index.js";
import {ICON_CAPACITY, type IconReport, type IconState, type ReportRow} from "../lib/iconReport.js";
import "./IconRegistry.css";

const states: Record<IconState, string> = {
	new: "New", unchanged: "Synced", changed: "Changed", missing: "Missing",
	unused: "Unused", unavailable: "No image", unknown: "Unknown",
};
const pilot = ["item:iron-plate", "item:processing-unit"];
const keyOf = (row: ReportRow) => `${row.category}:${row.id}`;
const selectable = (row: ReportRow) => row.category === "item"
	&& !row.conflict && ["new", "changed", "missing"].includes(row.state);
const number = (value?: number | null) => value?.toLocaleString() ?? "Unknown";

interface Props {
	report: IconReport;
	sheetUrl?: string;
	manage?: {
		plan(rows: ReportRow[]): Promise<IconReview>;
		apply(review: IconReview): Promise<void>;
	};
	demo?: boolean;
}

function Sprite({row}: {row: ReportRow}) {
	if (row.x === undefined || row.y === undefined) { return null; }
	return <span aria-hidden className="ir-sprite" style={{backgroundPosition: `-${row.x}px -${row.y}px`}} />;
}

function Catalog({rows, selected, choose}: {
	rows: ReportRow[]; selected: Set<string>; choose?: (ids: Set<string>) => void;
}) {
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState("all");
	const search = query.trim().toLowerCase();
	const visible = rows.filter(row => {
		if (filter === "selected") { return selected.has(keyOf(row)); }
		if (filter !== "all" && row.state !== filter && row.category !== filter) { return false; }
		return `${row.label} ${row.id}`.toLowerCase().includes(search);
	});
	function toggle(key: string) {
		const next = new Set(selected);
		if (!next.delete(key)) { next.add(key); }
		choose?.(next);
	}
	return <section>
		<div className="ir-toolbar">
			<input type="search" aria-label="Search icons" placeholder="Search name or prototype"
				value={query} onChange={e => {
					setQuery(e.target.value);
					if (filter === "selected") { setFilter("all"); }
				}} />
			<select aria-label="Filter icons" value={filter} onChange={e => {
				setFilter(e.target.value);
				if (e.target.value === "selected") { setQuery(""); }
			}}>
				<option value="all">All icons</option>
				{choose && <option value="selected">Selected</option>}
				<option value="item">Items</option>
				<option value="quality">Quality</option>
				{Object.entries(states).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
			</select>
		</div>
		<div className="ir-list" role="group" aria-label="Exported icons" key={filter + query}>
			{visible.map(row => <label key={keyOf(row)} className={selected.has(keyOf(row)) ? "ir-picked" : ""}>
				{choose && <input type="checkbox" checked={selected.has(keyOf(row))} aria-label={row.label}
					disabled={!selectable(row)} onChange={() => toggle(keyOf(row))} />}
				<Sprite row={row} />
				<span>{row.label}
					<small>{row.category} / {row.id}{row.category === "quality" && " · Text only"}</small>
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

function Preview({rows, selected}: {rows: ReportRow[]; selected: Set<string>}) {
	const [text, setText] = useState(false);
	const items = rows.filter(row => row.category === "item" && row.state !== "unused");
	const examples = items.filter(row => selected.has(keyOf(row))).slice(0, 3);
	if (!examples.length) { examples.push(...items.filter(row => pilot.includes(keyOf(row)))); }
	if (!examples.length) { examples.push(...items.slice(0, 2)); }
	const quality = rows.find(row => keyOf(row) === "quality:legendary" && row.state !== "unused")?.label;
	const caption = selected.size ? "Proposed with selection" : "Currently verified";
	return <div className="ir-example">
		<div className="ir-line"><strong>Chat preview</strong>
			<label><input type="checkbox" checked={text} onChange={e => setText(e.target.checked)} /> Text only</label>
		</div>
		{examples.length > 0 && <p>{examples.map((row, index) => {
			const icon = !text && (row.state === "unchanged" || selected.has(keyOf(row)));
			return <span key={keyOf(row)}>{index > 0 && ", "}
				<span className="ir-word">{icon && <Sprite row={row} />}{row.label}
					{row.id === "processing-unit" && quality && ` (${quality})`}
				</span>
			</span>;
		})}</p>}
		<small>{text ? "Text fallback" : caption}</small>
	</div>;
}

function Approval({review, rows, busy, back, confirm, demo}: {
	review: IconReview; rows: ReportRow[]; busy: boolean; back(): void; confirm(): void; demo?: boolean;
}) {
	const blocked = review.rows.filter(r => r.action === "conflict" || r.action === "unavailable").length;
	const reuse = review.rows.filter(r => r.action === "reuse").length;
	const free = review.remaining - review.creates;
	const [expired, setExpired] = useState(false);
	useEffect(() => {
		if (demo) { return; }
		const timeout = window.setTimeout(() => setExpired(true), Math.max(0, review.expires - Date.now()));
		return () => window.clearTimeout(timeout);
	}, [review.expires, demo]);
	return <section>
		<strong>Review selection · {number(rows.length)} {rows.length === 1 ? "item" : "items"}</strong>
		<p>Application {review.applicationId} · Pack {review.packId}</p>
		<div className="ir-list">
			{rows.map((row, i) => <div key={keyOf(row)}>
				<Sprite row={row} /><span>{row.label}<small>{row.id}</small></span>
				<span className="ir-state">{review.rows[i].action}</span>
			</div>)}
		</div>
		<p>{review.creates} uploads · {reuse} reused · {blocked} blocked ·{" "}
			{free < 0 ? `Short by ${-free} slots` : `${number(free)} slots left`}</p>
		<p>{demo ? "This simulation only changes this page." : "Uploads persist on the Discord application."}</p>
		{expired && !busy && <p role="alert">Review expired. Go back and review your selection again.</p>}
		<div className="ir-line">
			<button disabled={busy} onClick={back}>Back</button>
			<button className="ir-primary" disabled={busy || expired || free < 0 || blocked > 0} onClick={confirm}>
				{demo ? "Simulate sync" : `Confirm sync (${review.creates} uploads)`}
			</button>
		</div>
	</section>;
}

function Selection({report, manage, demo}: Props) {
	const [selected, choose] = useState(new Set<string>());
	const [review, setReview] = useState<IconReview>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const rows = [...report.rows].sort((a, b) => {
		const priority = (r: ReportRow) => (pilot.indexOf(keyOf(r)) + 1) || 4;
		return priority(a) - priority(b) || a.label.localeCompare(b.label);
	});
	const picks = rows.filter(row => selected.has(keyOf(row)));
	const eligible = rows.filter(selectable).map(keyOf);
	const preset = eligible.filter(key => pilot.includes(key));
	const tooMany = selected.size > ICON_CAPACITY;
	async function submit() {
		if (!manage || busy) { return; }
		setBusy(true);
		setError("");
		try {
			if (review) {
				await manage.apply(review);
			} else {
				const plan = await manage.plan(picks);
				if (report.revision !== plan.revision || report.applicationId !== plan.applicationId
					|| report.packId !== plan.packId || plan.rows.length !== picks.length
					|| plan.rows.some((row, i) => row.category !== picks[i].category || row.id !== picks[i].id)) {
					throw new Error("Export, bot or selection changed");
				}
				setReview(plan);
			}
		} catch {
			setReview(undefined);
			setError("Couldn’t complete this request. Refresh and review again before retrying.");
		} finally { setBusy(false); }
	}
	return <div className="ir-body">
		{review && manage ? <Approval review={review} rows={picks} busy={busy} demo={demo}
			back={() => setReview(undefined)} confirm={submit} />
			: <Catalog rows={rows} selected={selected} choose={manage && !busy ? choose : undefined} />}
		<aside>
			<Preview rows={rows} selected={selected} />
			{manage && !review && <>
				<div className="ir-line">
					<button disabled={!preset.length || busy} title="Iron plate and Processing unit"
						onClick={() => choose(new Set(preset))}>Select pilot</button>
					<button disabled={!eligible.length || busy}
						onClick={() => choose(new Set(eligible))}>Select all items</button>
				</div>
				<small>Select all covers the entire pack, even when filtered. Quality stays in text.</small>
				<strong aria-live="polite">
					{number(selected.size)} selected of {number(eligible.length)} eligible
				</strong>
				{tooMany && <p role="alert">Review up to {number(ICON_CAPACITY)} items at a time.
					{" "}Deselect some items to continue.</p>}
				<div className="ir-line">
					<button disabled={!selected.size || busy} onClick={() => choose(new Set())}>Clear</button>
					<button className="ir-primary" disabled={!selected.size || busy || tooMany}
						onClick={submit}>Review selection</button>
				</div>
			</>}
			{!manage && <small>Read only</small>}
			{busy && <p role="status">{review ? "Syncing icons…" : "Checking inventory…"}</p>}
			{error && <p role="alert">{error}</p>}
		</aside>
	</div>;
}

export function IconRegistry(props: Props) {
	const {report: r, sheetUrl} = props;
	return <div className="ir" style={{"--ir-sheet": sheetUrl ? `url("${sheetUrl}")` : "none"} as CSSProperties}>
		<div className="ir-line">
			<strong>{r.packName ?? "Unknown pack"}</strong>
			<small>Exported {r.exportedAt ? new Date(r.exportedAt).toLocaleDateString() : "unknown"}</small>
		</div>
		<div className="ir-stats">
			<div>{number(r.usable)}<small>Usable entries</small></div>
			<div>{number(r.unique)}<small>Unique images</small></div>
			<div>{number(r.counts?.unchanged)}<small>Synced entries</small></div>
			<div>{number(r.remaining)}<small>Free slots of {number(ICON_CAPACITY)}</small></div>
		</div>
		{r.steps.map(step => <p role="alert" key={step}>{step}</p>)}
		{r.rows.length > 0 && <Selection {...props} />}
		<div className="ir-line ir-footer">
			<small>Application {r.applicationId ?? "unknown"}</small>
			<small>Checked {new Date(r.checkedAt).toLocaleTimeString()}</small>
		</div>
	</div>;
}
