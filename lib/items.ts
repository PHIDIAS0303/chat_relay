import type {ApplicationEmoji} from "../discord/index.js";
import {escapeMarkup} from "./markup.js";

/** Optional assets from the instance's own mod pack. */
export interface ItemAssets {
	names: ReadonlyMap<string, string>;
	icon(category: "item" | "quality", id: string): string | undefined;
}

// Hosts already escaped brackets and underscores for Discord. Skip literal [[ and
// only interpret item tags, never arbitrary rich text, paths or special-item data.
const ITEM = /(?:\\\[){2}|\\\[item=((?:[\w.-]|\\_){1,128})(?:,quality=((?:[\w.-]|\\_){1,128}))?\\\]/g;

export function itemLabel(names: ItemAssets["names"], category: "item" | "quality", id: string) {
	const value = names.get(`${category}-name.${id}`)
		?? (category === "item" ? names.get(`entity-name.${id}`) : undefined);
	// Ignore unresolved Factorio substitutions, rich text and code-span delimiters.
	if (typeof value === "string" && value.trim() && value.length <= 128 && !/[`\r\n[\]<>@]|__/.test(value)) {
		return value.trim();
	}
	return id[0].toUpperCase() + id.slice(1).replace(/[-_]/g, " ");
}

/** Only the registry supplies Discord markup. Quality is always text. */
export function formatItems(
	message: string, names: ItemAssets["names"], lookup?: (id: string) => ApplicationEmoji | undefined,
) {
	const author = /^\*\*`[^`]*`\*\*: /.exec(message)?.[0] ?? "";
	const body = message.slice(author.length);
	let end = -1;
	const text = body.replace(ITEM, (tag, rawId: string | undefined, rawQuality: string | undefined, start: number) => {
		if (!rawId) { return tag; }
		const id = rawId.replaceAll("\\_", "_");
		const tier = rawQuality?.replaceAll("\\_", "_");
		const name = itemLabel(names, "item", id);
		const quality = tier && itemLabel(names, "quality", tier);
		const emoji = lookup?.(id);
		const prefix = emoji ? `<:${emoji.name}:${emoji.id}> ` : "";
		const space = end === start ? " " : "";
		end = start + tag.length;
		const display = quality ? `${name} (${quality})` : name;
		return space + prefix + escapeMarkup(display);
	});
	return author + text;
}
