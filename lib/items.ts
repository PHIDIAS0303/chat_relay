import type {LinkedItem} from "../index.js";

/** Optional assets from the instance's own mod pack. */
export interface ItemAssets {
	names: ReadonlyMap<string, string>;
	icon(category: "item" | "quality", id: string): string | undefined;
}

// Hosts already escaped brackets and underscores for Discord. Skip literal [[ and
// only interpret item tags, never arbitrary rich text, paths or special-item data.
const ITEM = /(?:\\\[){2}|\\\[item=((?:[\w.-]|\\_){1,128})(?:,quality=((?:[\w.-]|\\_){1,128}))?\\\]/g;
const MAX_CARDS = 3;

export function itemLabel(names: ItemAssets["names"], category: "item" | "quality", id: string) {
	const value = names.get(`${category}-name.${id}`)
		?? (category === "item" ? names.get(`entity-name.${id}`) : undefined);
	// Ignore unresolved Factorio substitutions, rich text and code-span delimiters.
	if (typeof value === "string" && value.trim() && value.length <= 128 && !/[`\r\n[\]<>@]|__/.test(value)) {
		return value.trim();
	}
	return id[0].toUpperCase() + id.slice(1).replace(/[-_]/g, " ");
}

/** Keep the complete line readable even when Discord cannot show the attachments. */
export function formatItems(message: string, assets: ItemAssets) {
	const items = new Map<string, LinkedItem>();
	const author = /^\*\*`[^`]*`\*\*: /.exec(message)?.[0] ?? "";
	const body = message.slice(author.length);
	let end = -1;
	const text = body.replace(ITEM, (tag, rawId: string | undefined, rawQuality: string | undefined, start: number) => {
		if (!rawId) { return tag; }
		const id = rawId.replaceAll("\\_", "_");
		const tier = rawQuality?.replaceAll("\\_", "_");
		const name = itemLabel(assets.names, "item", id);
		const quality = tier && itemLabel(assets.names, "quality", tier);
		if (items.size < MAX_CARDS && !items.has(tag)) {
			const icon = assets.icon("item", id);
			if (icon) {
				items.set(tag, {name, icon, quality, qualityIcon: tier && assets.icon("quality", tier)});
			}
		}
		const space = end === start ? " " : "";
		end = start + tag.length;
		const display = quality ? `${name} · ${quality}` : name;
		return `${space}\`${display}\``;
	});
	return {message: author + text, items: [...items.values()]};
}
