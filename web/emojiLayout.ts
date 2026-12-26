import {catalog, filterType, keyOf, type Group} from "./emojiCatalog.js";
import type {EmojiLayout, IconReport, ReportRow} from "../lib/iconReport.js";
export type {EmojiLayout} from "../lib/iconReport.js";

// Presentation only. The report remains authoritative for identities, permissions and writes.
// Each subgroup is an ordered list of category:id references, never a Discord ID.
export function layoutFor(report: IconReport) {
	const layout = report.layout;
	if (!layout || !report.revision || layout.packId !== report.packId || layout.revision !== report.revision) {
		return undefined;
	}
	return layout;
}

export interface GridTab {
	id: string;
	label: string;
	png: string;
	rows: Group[][];
}

function placement(entry: Group, places: Map<string, string[]>, parameters: string[]) {
	const members = entry.aliases;
	if (members.some(row => filterType(row) === "parameter")) { return parameters; }
	const item = members.find(row => row.category === "item" && places.has(keyOf(row)));
	const ref = item ?? members.find(row => places.has(keyOf(row)));
	return ref && places.get(keyOf(ref));
}

function hasImage(row: ReportRow) {
	return row.state !== "unused" && row.state !== "unavailable";
}

export function gridTabs(report: Pick<IconReport, "rows">, layout: EmojiLayout) {
	const definitions = layout.groups.filter(g => g.id !== "environment");
	const places = new Map<string, string[]>();
	for (const tab of definitions) {
		for (const row of tab.rows) {
			for (const key of row) { places.set(key, row); }
		}
	}
	const params: string[] = [];
	const positions = new Map<string[], Group[]>();
	const entries = catalog(report.rows);
	for (const entry of entries) {
		if (!hasImage(entry.row)) { continue; }
		const position = placement(entry, places, params);
		if (!position) { continue; }
		const list = positions.get(position) ?? [];
		list.push(entry);
		positions.set(position, list);
	}
	return definitions.map(({id, label, png, rows}) => {
		const ordered = id === "signals" ? [...rows, params] : rows;
		const lines = ordered.map(line => {
			const rank = new Map(line.map((key, index) => [key, index]));
			const groups = positions.get(line) ?? [];
			if (line === params) {
				return groups.sort((a, b) => a.row.id.localeCompare(b.row.id, "en", {numeric: true}));
			}
			// An entity can inherit its item's subgroup but have no order string of its own.
			// Prefer item positions within the row just as we do when choosing the row.
			const order = (g: Group) => {
				const items = g.aliases.filter(r => r.category === "item" && rank.has(keyOf(r)));
				const refs = items.length ? items : g.aliases;
				return Math.min(...refs.map(r => rank.get(keyOf(r)) ?? Infinity));
			};
			return groups.sort((a, b) => order(a) - order(b));
		});
		return {id, label, png, rows: lines.filter(line => line.length)};
	}).filter(tab => tab.rows.length);
}
