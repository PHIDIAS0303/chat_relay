import type {ApplicationEmoji} from "../discord/index.js";
import type {IconCategory} from "./iconReport.js";
import {escapeMarkup} from "./markup.js";

/** Optional assets from the instance's own mod pack. */
export interface ItemAssets {
	names: ReadonlyMap<string, string>;
	icon(category: IconCategory, id: string): string | undefined;
}

export type EmojiLookup = (category: IconCategory, id: string) => ApplicationEmoji | undefined;

export function emojiText(emoji?: ApplicationEmoji) {
	return emoji ? `<:${emoji.name}:${emoji.id}>` : "";
}

// Hosts already escaped brackets and underscores for Discord. Skip literal [[ and
// only interpret item and location tags, never arbitrary paths or special-item data.
const prototype = String.raw`((?:[\w.-]|\\_){1,128})`;
const LINK = new RegExp(
	String.raw`(?:\\\[){2}|\\\[(item|planet|space-location)=${prototype}(?:,quality=${prototype})?\\\]`, "g",
);

export function itemLabel(names: ItemAssets["names"], category: IconCategory, id: string) {
	const value = names.get(`${category}-name.${id}`)
		?? (category === "item" ? names.get(`entity-name.${id}`) : undefined);
	// Ignore unresolved Factorio substitutions, rich text and code-span delimiters.
	if (typeof value === "string" && value.trim() && value.length <= 128 && !/[`\r\n[\]<>@]|__/.test(value)) {
		return value.trim();
	}
	return id[0].toUpperCase() + id.slice(1).replace(/[-_]/g, " ");
}

/** Only verified icons supply markup. Keep the tier name even when the badge is available. */
export function formatItems(
	message: string, names: ItemAssets["names"], lookup?: EmojiLookup,
	options: {qualityBadges?: boolean; locationsOnly?: boolean} = {},
) {
	const author = /^\*\*`[^`]*`\*\*(?::)? /.exec(message)?.[0] ?? "";
	const body = message.slice(author.length);
	let end = -1;
	const text = body.replace(LINK, (tag, kind: string, rawId: string, rawTier: string | undefined, start: number) => {
		if (!rawId || (rawTier && kind !== "item") || (options.locationsOnly && kind === "item")) { return tag; }
		const category = kind === "item" ? "item" : "space-location";
		const id = rawId.replaceAll("\\_", "_");
		const tier = rawTier?.replaceAll("\\_", "_");
		const name = escapeMarkup(itemLabel(names, category, id));
		const emoji = emojiText(lookup?.(category, id));
		const badge = tier && options.qualityBadges && emojiText(lookup?.("quality", tier));
		const space = end === start ? " " : "";
		end = start + tag.length;
		const quality = tier && escapeMarkup(itemLabel(names, "quality", tier));
		const suffix = quality ? ` (${badge ? `${badge} ` : ""}${quality})` : "";
		return space + (emoji ? `${emoji} ` : "") + name + suffix;
	});
	return author + text;
}
