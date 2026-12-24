import {createContext, useContext, useMemo, useState} from "react";
import {useGrowingList} from "./useGrowingList.js";
import {RemovalDialog, removalLabel, SelectionBar, type Progress} from "./EmojiRemoval.js";
import {OtherEmojis, type OtherEmojiProps} from "./OtherEmojis.js";
import {GraphicsSprite, GraphicsThumbnails, IconPlaceholder, ThumbnailContext} from "./GraphicsThumbnails.js";
import {Link, useAccount} from "@clusterio/web_ui";
import {useNavigate} from "react-router-dom";
import {Button, Modal, Tooltip} from "antd";
import {
	addable, additionsOf, catalog, categoryNames, imageOf, keyOf, matchedRow, matches, normalized, removable,
	withUnlinked, type Group, type View,
} from "./emojiCatalog.js";
import {CheckCircleFilled, DeleteOutlined, LinkOutlined, PlusOutlined} from "@ant-design/icons";
import {
	iconSource, ICON_CAPACITY, type IconReport, type IconState, type ReportRow,
} from "../lib/iconReport.js";
import "./IconRegistry.css";

const states: Record<IconState, string> = {
	new: "Not added", unchanged: "On Discord", changed: "Changed", missing: "Missing",
	unused: "Unused", unavailable: "No image", unknown: "Unknown",
};
const selectable = (row: ReportRow) => addable(row) || removable(row)
	|| Boolean(!row.conflict && row.state === "unchanged" && row.emojiName);
const number = (value?: number | null) => value?.toLocaleString() ?? "Unknown";
interface Props {
	view: View;
	setView(value: View): void;
	shared: boolean;
	setShared(value: boolean): void;
	report: IconReport | null;
	other?: OtherEmojiProps;
	filter: string;
	setFilter(value: string): void;
	tokenDraft?: boolean;
	name: string;
	query: string;
	setQuery(text: string): void;
	busy: boolean;
	keep?: Set<string>;
	progress: Progress;
	remove?(rows: ReportRow[], keep: Set<string>): Promise<void>;
	sync?(rows: ReportRow[], keep?: Set<string>): Promise<string | undefined>;
}

function Sprite({row}: {row: ReportRow}) {
	const observe = useContext(ThumbnailContext);
	if (observe && row.state !== "unused" && row.state !== "unavailable") {
		return <GraphicsSprite row={row} observe={observe} />;
	}
	return <IconPlaceholder />;
}

function DiscordStatus({row}: {row: ReportRow}) {
	if (row.conflict) { return <span className="ir-conflict">Conflict</span>; }
	const installed = row.state === "unchanged";
	return <div className={`ir-state ir-${row.state}`}>
		<span>{installed && <CheckCircleFilled aria-hidden />} {states[row.state]}</span>
		{row.emojiName && (installed || removable(row)) && <code>:{row.emojiName}:</code>}
	</div>;
}

function SharedDetails({group: {aliases, row}}: {group: Group}) {
	// Current artwork can match even when the entries still point to different older emojis.
	const links = new Map(aliases.filter(item => item.emojiId && item.emojiName && !item.conflict
		&& (item.state === "unchanged" || item.removal)).map(item => [item.emojiId, item]));
	const single = links.size === 1 ? [...links.values()][0] : undefined;
	const status = {...states, unchanged: "Linked", new: "Unlinked"};
	const slots = links.size ? `${links.size} Discord emoji slot${links.size === 1 ? "" : "s"} in use`
		: "1 Discord emoji slot needed";
	return <div className="ir-shared">
		<div className="ir-shared-heading">
			<Sprite row={row} />
			<div>
				{single && <code>:{single.emojiName}:</code>}
				<div>{aliases.length} objects share this image · {slots}</div>
			</div>
		</div>
		<div className="ir-shared-scroll">
			<table aria-label="Objects sharing this image">
				<thead><tr><th>Factorio object</th><th>Type</th><th>Status</th></tr></thead>
				<tbody>{aliases.map(item => <tr key={keyOf(item)}>
					<td><Tooltip title={item.id} trigger={["hover", "focus", "click"]}>
						<button type="button">{item.label}</button>
					</Tooltip></td>
					<td>{categoryNames[item.category]}</td>
					<td>
						<span className={item.conflict ? "ir-conflict" : `ir-${item.state}`}>
							{item.conflict ? "Conflict" : status[item.state]}
						</span>
						{item.emojiName && (!single || single.emojiId !== item.emojiId)
							&& <code>:{item.emojiName}:</code>}
					</td>
				</tr>)}</tbody>
			</table>
		</div>
		{[...links.values()].map(({emojiName, emojiId, removal}) => removal
			&& <div key={emojiId} className="ir-shared-impact">
				Removing <code>:{emojiName}:</code> affects {removal.entries}{" "}
				{removal.entries === 1 ? "entry" : "entries"}
				{removal.packs > 1 && ` across ${removal.packs} mod packs`}.
			</div>)}
	</div>;
}

function Shared({group, label, link, busy}: {group: Group; label: string; link?(): void; busy: boolean}) {
	const remaining = group.members.filter(addable);
	const [open, setOpen] = useState(false);
	return <>
		<button className="ir-shared-count" aria-label={`Shared image for ${label}, ${group.aliases.length} objects`}
			onClick={() => setOpen(true)}>
			<LinkOutlined aria-hidden /> Shared · {group.aliases.length}
		</button>
		<Modal open={open} width={580} title={label} onCancel={() => setOpen(false)}
			footer={link && remaining.length > 0 ? <Button type="primary" disabled={busy} icon={<LinkOutlined />}
				onClick={() => { setOpen(false); link(); }}>Link remaining ({remaining.length})</Button> : null}>
			{open && <SharedDetails group={group} />}
		</Modal>
	</>;
}

// A filter can match an unlinked object. Never offer its sibling's emoji for removal.
const unlinkedMatch = (row: ReportRow, display: ReportRow) => row.state === "unchanged" && addable(display);

function IconRow({group, checked, toggle, busy, remove, add, full, display}: {
	display: ReportRow;
	group: Group; checked: boolean; toggle?(): void; busy: boolean; full: boolean;
	remove?(): void; add?(): void;
}) {
	const {row, aliases} = group;
	const kind = categoryNames[display.category];
	const unlinked = unlinkedMatch(row, display);
	const action = unlinked ? "Link remaining" : "Add emoji";
	return <tr className={checked ? "ir-picked" : ""}>
		<th scope="row"><label title={display.id}>
			{toggle && <input type="checkbox" checked={checked} aria-label={display.label} aria-description={kind}
				disabled={busy || unlinked || (add ? !selectable(row) : !row.removal)} onChange={toggle} />}
			<Sprite row={row} />
			<span>{display.label}
				{display.category !== "item" && <small>{categoryNames[display.category]}</small>}
			</span>
		</label></th>
		<td>{aliases.length > 1 && <Shared group={group} label={display.label}
			busy={busy} link={row.state === "unchanged" ? add : undefined} />}</td>
		<td><DiscordStatus row={row} />
			{unlinked && <small>Object unlinked</small>}</td>
		<td><div className="ir-row-actions">
			{remove && !unlinked && removable(row) && <button className="ir-remove" disabled={busy}
				aria-label={`Remove from Discord for ${display.label}`} aria-description={kind}
				onClick={remove}><DeleteOutlined aria-hidden /> Remove from Discord</button>}
			{add && (unlinked || addable(row)) && <button className="ir-add"
				disabled={busy || (full && !unlinked && !row.reusable)}
				aria-label={`${action} for ${display.label}`} aria-description={kind} onClick={add}>
				<PlusOutlined aria-hidden /> {!unlinked && row.reusable ? "Link emoji" : action}</button>}
		</div></td>
	</tr>;
}

function Filter({value, busy, change, other}: {
	value: string; busy: boolean; change(value: string): void; other?: OtherEmojiProps;
}) {
	return <select aria-label="Filter icons" value={value} disabled={busy} onChange={e => change(e.target.value)}>
		<option value="all">All types</option>
		<option value="item">Items</option>
		<option value="entity">Entities</option>
		<option value="virtual-signal">Virtual signals</option>
		<option value="fluid">Fluids</option>
		<option value="space-location">Planets &amp; locations</option>
		{other && <option value="other" disabled={other.disabled}>Unlinked Discord emojis</option>}
	</select>;
}

const tabs = {installed: "On Discord", available: "Available to add", all: "All"} as const;

function Toolbar({report, view, setView, filter, setFilter, query, setQuery, other,
	shared, setShared, busy, selected, reset, installed}: Props & {
		selected: boolean; reset(): void; installed: number;
	}) {
	const external = filter === "other";
	function changeType(type: string) {
		reset();
		setFilter(type);
		if (type === "other") {
			setShared(false);
			if (view === "available") { setView("installed"); }
		}
	}
	return <>
		<div className="ir-line ir-views">
			<div>{(Object.keys(tabs) as View[]).map(key => (
				<button key={key} disabled={busy} aria-pressed={key === view && !selected} onClick={() => {
					if (key === "available" && external) { changeType("all"); }
					reset();
					setView(key);
				}}>{tabs[key]}{key === "installed" && <span className="ir-count" aria-hidden>
						{number(installed)}
					</span>}</button>))}</div>
			{report && <PackLink report={report} />}
		</div>
		<div className="ir-toolbar">
			<input type="search" aria-label="Search emojis" placeholder="Search items or emojis"
				disabled={busy || selected} value={query}
				onChange={e => setQuery(e.target.value)} />
			<Filter value={filter} busy={busy || selected} other={other} change={changeType} />
			{!external && <button aria-pressed={shared} disabled={busy || selected}
				onClick={() => setShared(!shared)}>Shared</button>}
		</div>
	</>;
}

function showExternal({shared, view, other}: Props, only: boolean) {
	return Boolean(other && !other.disabled && !only && !shared && view !== "available");
}

function selectionData(
	props: Props, groups: Group[], choices: Group[], selected: Set<string>, editing: boolean, only: boolean,
) {
	const {query, view, filter, shared, report, busy, sync} = props;
	const picked = choices.filter(({row}) => selected.has(keyOf(row)));
	const listed = view === "available" ? choices : groups;
	const search = normalized(query);
	const filtered = only ? picked : listed.filter(group => matches(group, view, filter, search, shared));
	const visible = filtered.map(group => ({
		group, display: only ? group.row : matchedRow(group, filter, search) ?? group.row,
	}));
	const eligible = visible
		.filter(({group: {row}, display}) => !unlinkedMatch(row, display))
		.map(({group}) => group.row)
		.filter(row => (sync ? selectable(row) : Boolean(row.removal))).map(keyOf);
	const additions = picked.filter(({row}) => addable(row));
	// Entries that shared an old image can now show different artwork. Remove their emoji once.
	const removals = [...new Map(picked.filter(({row}) => removable(row)).map(({row}) => [row.emojiId, row])).values()];
	const slots = new Set(additions.filter(({row}) => !row.reusable).map(({row}) => imageOf(row))).size;
	const free = report?.remaining;
	const over = typeof free === "number" && slots > free;
	const images = new Set(additions.map(({row}) => imageOf(row))).size;
	const tooMany = additionsOf(additions).length > ICON_CAPACITY;
	const blocked = Boolean(busy || editing);

	const showCatalog = filter !== "other" && groups.length > 0
		&& Boolean(visible.length || selected.size || !showExternal(props, only));
	return {
		selected, only, showCatalog, visible, eligible, additions, images, removals,
		slots, free, over, tooMany, blocked,
	};
}

function CatalogActions({props, data, choose, review, confirm, submit}: {
	props: Props; data: ReturnType<typeof selectionData>; choose(keys: Set<string>): void;
	review(): void; confirm(rows: ReportRow[]): void; submit(groups: Group[]): void;
}) {
	const {remove, sync, report, name, busy, view} = props;
	const {eligible, selected, only, blocked, removals, additions, images, tooMany, slots, over, free} = data;
	const server = Boolean(report?.server);
	const canSelect = Boolean(sync || remove);
	const kind = server ? "server" : "app";
	const noun = images === 1 ? "emoji" : "emojis";
	return <>
		{canSelect && <SelectionBar matches={eligible} selected={selected} choose={choose} busy={blocked}
			scope="Factorio" visible={data.visible.length} only={only} review={review}>
			{remove && removals.length > 0 && <button className="ir-remove" disabled={blocked}
				onClick={() => confirm(removals)}>{removalLabel(removals.length, server)}</button>}
			{sync && additions.length > 0 && <button className="ir-primary" title={`Add to ${name}`}
				disabled={blocked || props.tokenDraft || tooMany || over} onClick={() => submit(additions)}>
				{busy ? "Checking…" : `Add ${number(images)} ${kind} ${noun}`}</button>}
		</SelectionBar>}
		{tooMany && <p role="alert">Add up to {number(ICON_CAPACITY)} entries at a time.</p>}
		{over && typeof free === "number"
			&& <p role="alert">Selection needs {number(slots)} slots. {number(free)} available.
				{" "}Deselect {number(slots - free)} or remove existing emojis first.</p>}
		{!over && slots > 0 && typeof free === "number"
			&& <small>{number(free - slots)} slots free after adding</small>}
		{!over && free === 0 && view !== "installed"
			&& <small>All slots are in use. Remove an emoji to make room.</small>}
	</>;
}

function Empty(props: Props) {
	const filtered = props.query || props.shared || props.filter !== "all";
	const message = props.view === "available" ? "No more icons to add" : "No emojis here yet";
	return <div className="ir-empty">
		<p>{filtered ? "No matching icons" : message}</p>
		<button onClick={() => {
			props.setFilter("all");
			props.setQuery("");
			props.setShared(false);
			props.setView("all");
		}}>Show all icons</button>
	</div>;
}

function Selection(props: Props) {
	const {report, sync, remove, progress, name, busy, query, filter, shared, view,
		other, keep} = props;
	const groups = useMemo(() => catalog(report?.rows ?? []), [report]);
	const choices = useMemo(() => withUnlinked(groups), [groups]);
	const [selected, setSelected] = useState(() => new Set(
		choices.filter(({row}) => selectable(row) && keep?.has(keyOf(row))).map(({row}) => keyOf(row))
	));
	const [error, setError] = useState("");
	const [editing, setEditing] = useState(false);
	const [otherCount, setOtherCount] = useState(0);
	const installed = new Set(groups.flatMap(({row}) => row.emojiId ?? [])).size + otherCount;
	const [only, setOnly] = useState(false);
	const [removing, setRemoving] = useState<ReportRow[]>();
	if (removing && (!remove || removing.some(row => !report?.rows.includes(row)))) { setRemoving(undefined); }
	const showOther = showExternal(props, only);
	const data = selectionData(props, groups, choices, selected, editing, only);
	const {visible, blocked, free, showCatalog} = data;
	const listed = view + filter + query + shared + only;
	const {shown, more} = useGrowingList(visible, listed);
	function choose(next: Set<string>) {
		setSelected(next);
		setError("");
		if (!next.size) { setOnly(false); }
	}
	function toggle(row: ReportRow) {
		const next = new Set(selected);
		if (!next.delete(keyOf(row))) { next.add(keyOf(row)); }
		choose(next);
	}
	async function submit(targets: Group[]) {
		const items = additionsOf(targets);
		if (!sync || blocked || props.tokenDraft || !items.length) { return; }
		if (items.length > ICON_CAPACITY) { setError("Too many entries to add at once."); return; }
		const remaining = new Set(selected);
		for (const {row} of targets) { remaining.delete(keyOf(row)); }
		for (const row of items) { remaining.delete(keyOf(row)); }
		setError("");
		const failure = await sync(items, remaining);
		if (failure) { setError(failure); }
	}
	const server = Boolean(report?.server);
	const destinationId = report?.server?.id ?? report?.applicationId ?? "";
	const canSelect = Boolean(sync || remove);
	return <section>
		<Toolbar {...props} installed={installed} selected={only} busy={busy || editing} reset={() => setOnly(false)} />
		{showCatalog && <>
			<CatalogActions data={data} props={props} choose={choose} review={() => setOnly(!only)}
				confirm={setRemoving} submit={items => { void submit(items); }} />
			{error && <p role="alert">{error}</p>}
			<div className="ir-list" role="group" aria-label="Factorio icons"
				key={listed}>
				<table aria-label="Factorio emojis">
					<thead><tr>
						<th scope="col">Factorio object</th>
						<th scope="col">Artwork</th>
						<th scope="col">Discord emoji</th>
						<th scope="col">Actions</th>
					</tr></thead>
					<tbody>{shown.map(({group, display}) => <IconRow key={keyOf(group.row)} group={group}
						display={display}
						checked={!unlinkedMatch(group.row, display) && selected.has(keyOf(group.row))}
						toggle={canSelect ? () => toggle(group.row) : undefined}
						busy={blocked || Boolean(props.tokenDraft)} full={free === 0}
						remove={remove ? () => setRemoving([group.row]) : undefined}
						add={sync ? () => { void submit([group]); } : undefined} />)}</tbody>
				</table>
				{more}
			</div>
			{!canSelect && <small>Read only</small>}
		</>}
		{!visible.length && !showOther && groups.length > 0 && <Empty {...props} />}
		{other && !other.disabled && <OtherEmojis active={showOther} {...other} key={other.destination}
			onCount={setOtherCount} query={query} filter={filter} report={report}
			setQuery={props.setQuery} onEditing={setEditing}
			combined={showCatalog} />}
		{removing && remove && <RemovalDialog
			entries={removing.map(row => ({id: row.emojiId!, name: row.emojiName!, removal: row.removal,
				also: row.state === "unchanged" ? [] : report!.rows
					.filter(entry => entry.emojiId === row.emojiId && entry !== row).map(entry => entry.label)}))}
			server={server} destinationId={destinationId} progress={progress} name={name} busy={busy}
			close={() => setRemoving(undefined)} confirm={() => {
				const remaining = new Set(selected);
				const removed = new Set(removing.map(row => row.emojiId));
				for (const {row} of groups) { if (removed.has(row.emojiId)) { remaining.delete(keyOf(row)); } }
				void remove(removing, remaining).finally(() => setRemoving(undefined));
			}} />}
	</section>;
}

export const HasRelayDraft = createContext(false);

function PackLink({report}: {report: Pick<IconReport, "packId" | "packName">}) {
	const account = useAccount();
	const dirty = useContext(HasRelayDraft);
	const navigate = useNavigate();
	const [leaving, setLeaving] = useState(false);
	const path = `/mods/mod-packs/${report.packId}/view`;
	function checkDraft(event: React.MouseEvent) {
		if (!dirty || event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) { return; }
		event.preventDefault();
		setLeaving(true);
	}
	const name = report.packName || (report.packId === null ? "Unknown pack" : `#${report.packId}`);
	return <span className="ir-pack">Mod pack{" "}
		{report.packId !== null && account.hasPermission("core.mod_pack.subscribe")
			? <Link to={path} onClick={checkDraft}>{name}</Link> : <strong>{name}</strong>}
		<Modal open={leaving} title="Discard unsaved changes?" okText="Discard and open"
			okButtonProps={{danger: true}} cancelButtonProps={{autoFocus: true}}
			onCancel={() => setLeaving(false)} onOk={() => navigate(path)}>
			Opening {name} will discard your unsaved Chat Relay settings and template edits.
		</Modal>
	</span>;
}

export function SwitchingInventory({pack, name, filter, query, other}:
	Pick<Props, "name" | "filter" | "query" | "other"> & {
		pack: Pick<IconReport, "packId" | "packName" | "usable" | "unique">;
	}) {
	const label = "Search emojis";
	return <div className="ir" aria-busy="true">
		<PackLink report={pack} />
		<div className="ir-toolbar">
			<input type="search" aria-label={label} placeholder={label} disabled
				value={query} />
			<Filter value={filter} busy other={other} change={() => {}} />
		</div>
		<div className="ir-loading" role="status">Loading emojis for {name}…</div>
	</div>;
}

export function IconRegistry(props: Props) {
	const {report: r} = props;
	if (!r) { return props.other ? <div className="ir"><Selection {...props} /></div> : null; }
	return <div className="ir">
		{r.steps.map(step => <p role="alert" key={step}>{step}</p>)}
		{(r.rows.length > 0 || props.other) && <GraphicsThumbnails report={r}>
			<Selection {...props} />
		</GraphicsThumbnails>}
		<div className="ir-line ir-footer">
			<small>{props.name} · {iconSource(r)}</small>
			<small>Checked {new Date(r.checkedAt).toLocaleTimeString()}</small>
		</div>
	</div>;
}
