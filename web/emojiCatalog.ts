import type {ReportRow} from "../lib/iconReport.js";

export type View = "installed" | "available" | "all";
export const keyOf = (row: ReportRow) => `${row.category}:${row.id}`;
export const addable = (row: ReportRow) => !row.conflict && ["new", "changed", "missing"].includes(row.state);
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

// A partially bound image can have two distinct actions. Never include unbound aliases in a deletion.
export function catalog(rows: ReportRow[]) {
	const images = new Map<string, ReportRow[]>();
	const groups = new Map<string, Group>();
	for (const row of rows) {
		if (row.quality || row.category === "quality") { continue; }
		const image = row.imageGroup === undefined ? row.emojiId ?? keyOf(row) : String(row.imageGroup);
		const aliases = images.get(image) ?? [];
		aliases.push(row);
		images.set(image, aliases);
		const action = addable(row) ? "add" : row.emojiId ?? keyOf(row);
		const key = JSON.stringify([image, action]);
		const group = groups.get(key) ?? {row, members: [], aliases};
		group.members.push(row);
		if (row.state === "changed" || (row.state === "missing" && group.row.state !== "changed")
			|| row.emojiName === row.id.replaceAll("-", "_")) { group.row = row; }
		groups.set(key, group);
	}
	return [...groups.values()].sort((a, b) => byName.compare(a.row.label, b.row.label));
}

export function matches(group: Group, view: View, type: string, search: string, shared: boolean) {
	if (shared && group.aliases.length < 2) { return false; }
	if (view === "installed" && !group.row.emojiId) { return false; }
	if (view === "available" && !addable(group.row)) { return false; }
	return group.members.some(row => (type === "all" || type === row.category || type === row.state)
		&& [row.label, row.id, row.emojiName ?? ""].some(text => normalized(text).includes(search)));
}
