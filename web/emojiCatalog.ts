import {prototypeSlug, type IconCategory, type ReportRow} from "../lib/iconReport.js";

export const categoryNames: Record<IconCategory, string> = {
	item: "Item", entity: "Entity", "space-location": "Planet or location",
	fluid: "Fluid", "virtual-signal": "Virtual signal", quality: "Quality",
};

// The inventory has no subgroup field. Classify only Factorio's known parameters for display,
// keeping the real category on each reference for sync, linked objects and removal.
export function filterType({category, id}: ReportRow) {
	if ((category === "item" || category === "entity" || category === "fluid") && /^parameter-[0-9]$/.test(id)) {
		return "parameter";
	}
	if (category === "virtual-signal" && /^signal-(item|fuel|fluid|signal)-parameter$/.test(id)) {
		return "parameter";
	}
	return category;
}

// Only a search hint. An exact Discord name does not establish artwork, ownership or a binding.
export function nameIndex(rows: ReportRow[]) {
	const index = new Map<string, ReportRow[]>();
	for (const row of rows) {
		if (row.quality || row.category === "quality" || row.state === "unused") { continue; }
		const name = prototypeSlug(row.id);
		if (name.length < 2 || name.length > 32) { continue; }
		const candidates = index.get(name) ?? [];
		candidates.push(row);
		index.set(name, candidates);
	}
	return index;
}

export type View = "installed" | "available" | "all";
export const keyOf = (row: ReportRow) => `${row.category}:${row.id}`;
export const addable = (row: ReportRow) => !row.conflict && ["new", "changed", "missing"].includes(row.state);
// A changed or unused entry can still hold a slot for its old image.
export const removable = (row: ReportRow) => Boolean(row.removal && row.emojiId && row.emojiName && !row.conflict);
export function normalized(value: string) {
	const raw = value.trim().toLowerCase().replace(/^:|:$/g, "");
	return raw.replace(/[_\s-]+/g, " ").trim() || raw || value.trim();
}
const byName = new Intl.Collator(undefined, {numeric: true});

export interface Group {
	row: ReportRow;
	members: ReportRow[];
	aliases: ReportRow[];
}
const byLabel = (a: Group, b: Group) => byName.compare(a.row.label, b.row.label);

/** One slot per distinct image, even when its entries are listed apart. */
export const imageOf = (row: ReportRow) => (row.imageGroup === undefined ? row.emojiId ?? keyOf(row)
	: String(row.imageGroup));

function preferred(row: ReportRow, current: ReportRow) {
	if (row.state === "changed" || (row.state === "missing" && current.state !== "changed")) { return true; }
	if (row.emojiName !== row.id.replaceAll("-", "_")) { return false; }
	// A placed entity and its item can both have the Discord name. Prefer the inventory item.
	return current.category !== "item" || current.emojiName !== current.id.replaceAll("-", "_");
}

// Keep distinct historical Discord IDs independently removable, even if their new artwork matches.
export function catalog(rows: ReportRow[]) {
	const images = new Map<string, ReportRow[]>();
	const groups = new Map<string, Group>();
	const installed = new Map<string, ReportRow>();
	for (const row of rows) {
		if (row.quality || row.category === "quality") { continue; }
		// Historical links remain in the full report for accurate removal warnings.
		if (row.state === "unused" && row.category === "space-location") { continue; }
		const image = imageOf(row);
		const aliases = images.get(image) ?? [];
		aliases.push(row);
		images.set(image, aliases);
		if (row.state === "unchanged" && row.emojiId && !row.conflict && !installed.has(image)) {
			installed.set(image, row);
		}
	}
	for (const [image, aliases] of images) {
		for (const row of aliases) {
			const linked = !row.emojiId && addable(row) ? installed.get(image) : undefined;
			const primary = linked ?? row;
			const action = addable(primary) ? "add" : "";
			const key = JSON.stringify([image, action, primary.emojiId ?? (action || keyOf(primary))]);
			const group = groups.get(key) ?? {row: primary, members: [], aliases};
			group.members.push(row);
			if (!linked && preferred(row, group.row)) { group.row = row; }
			groups.set(key, group);
		}
	}
	return [...groups.values()].sort(byLabel);
}

/**
 * Also list objects that could use an emoji their image already has. Each is available to link under its own
 * key, so selecting it never selects the linked object whose emoji could be removed.
 */
export const withUnlinked = (groups: Group[]) => groups.flatMap(group => {
	const members = group.row.state === "unchanged" ? group.members.filter(addable) : [];
	return members.length ? [group, {...group, row: members[0], members}] : [group];
}).sort(byLabel);

/** Adding an image links all its eligible entries, including those listed apart. */
export const additionsOf = (groups: Group[]) => [...new Set(groups.flatMap(group => {
	const rows = group.row.state === "unchanged" ? group.members : group.aliases;
	return rows.filter(addable);
}))];

// A filter can match an unlinked object. Never offer its sibling's emoji for removal.
export const unlinkedMatch = (row: ReportRow, display: ReportRow) => row.state === "unchanged" && addable(display);

export function matchedRow(group: Group, type: string, search: string) {
	const match = (row: ReportRow) => (type === "all" || type === filterType(row))
		&& [row.label, row.id, row.emojiName ?? ""].some(text => normalized(text).includes(search));
	return match(group.row) ? group.row : group.members.find(match);
}

export function matches(group: Group, view: View, type: string, search: string) {
	if (view === "installed" && !group.row.emojiId) { return false; }
	if (view === "available" && !addable(group.row)) { return false; }
	return Boolean(matchedRow(group, type, search));
}
