import {catalog, filterType, keyOf, type Group} from "./emojiCatalog.js";
import type {IconReport, ReportRow} from "../lib/iconReport.js";

// Presentation only. The report remains authoritative for identities, permissions and writes.
// Each subgroup is an ordered list of category:id references, never a Discord ID.
export interface EmojiLayout {
	packId: number;
	packName?: string;
	groups: {id: string; label: string; png: string; rows: string[][]}[];
}

declare const __EMOJI_LAYOUT__: EmojiLayout;
const local = typeof __EMOJI_LAYOUT__ === "undefined" ? undefined : __EMOJI_LAYOUT__;

export function layoutFor(report: IconReport & {layout?: EmojiLayout}) {
	const layout = report.layout ?? local;
	if (!layout || !report.revision || layout.packId !== report.packId) { return undefined; }
	if (layout.packName && layout.packName !== report.packName) { return undefined; }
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

export function gridTabs(report: IconReport, layout: EmojiLayout) {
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
			const order = (g: Group) => Math.min(...g.aliases.map(r => rank.get(keyOf(r)) ?? Infinity));
			return groups.sort((a, b) => order(a) - order(b));
		});
		return {id, label, png, rows: lines.filter(line => line.length)};
	}).filter(tab => tab.rows.length);
}
