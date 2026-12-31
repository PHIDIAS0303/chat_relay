import {ICON_TYPES, type IconCategory} from "./iconReport.js";
import {escapeMarkup} from "./markup.js";

/** Optional assets from the instance's own mod pack. */
export interface ItemAssets {
	names: ReadonlyMap<string, string>;
}

/** Optional hints for the v1 emitter. Only the relay chooses the pack, bot and destination. */
export interface PrototypeRef {
	readonly category: "item" | "quality";
	readonly id: string;
}

type Emoji = {readonly name: string, readonly id: string};
export type EmojiLookup = (category: IconCategory, id: string) => Emoji | undefined;

export function emojiText(emoji?: Emoji) {
	return emoji ? `<:${emoji.name}:${emoji.id}>` : "";
}

// Hosts already escaped brackets and underscores for Discord. Skip literal [[ and
// only interpret supported icon tags, never arbitrary paths or special-item data.
const prototype = String.raw`((?:[\w.-]|\\_){1,128})`;
const tags = [...ICON_TYPES, "planet"].join("|");
export const hasIconLink = new RegExp(String.raw`\\\[(?:${tags})=`);
const LINK = new RegExp(
	String.raw`(?:\\\[){2}|\\\[(${tags})=${prototype}(?:,quality=${prototype})?\\\]`, "g",
);

export function itemLabel(names: ItemAssets["names"], category: IconCategory, id: string) {
	const value = names.get(`${category}-name.${id}`)
		?? (category === "item" ? names.get(`entity-name.${id}`) : undefined);
	return localizedLabel(value, id);
}

export function localizedLabel(value: string | undefined, id: string) {
	// Ignore unresolved Factorio substitutions, rich text and code-span delimiters.
	if (typeof value === "string" && value.trim() && value.length <= 128 && !/[`\r\n[\]<>@]|__/.test(value)) {
		return value.trim();
	}
	return id[0].toUpperCase() + id.slice(1).replace(/[-_]/g, " ");
}

/** All qualities share the item's verified base icon or its name alone. */
export function formatItems(
	message: string, names: ItemAssets["names"], lookup?: EmojiLookup,
	options: {locationsOnly?: boolean} = {},
) {
	const author = /^\*\*`[^`]*`\*\*(?::)? /.exec(message)?.[0] ?? "";
	const body = message.slice(author.length);
	let end = -1;
	const text = body.replace(LINK, (tag, kind: string, rawId: string, rawTier: string | undefined, start: number) => {
		if (!rawId || (rawTier && kind !== "item" && kind !== "entity")) { return tag; }
		const category = kind === "planet" ? "space-location" : kind as IconCategory;
		if (options.locationsOnly && category !== "space-location") { return tag; }
		const id = rawId.replaceAll("\\_", "_");
		const name = escapeMarkup(itemLabel(names, category, id));
		const emoji = emojiText(lookup?.(category, id));
		const space = end === start ? " " : "";
		end = start + tag.length;
		return space + (emoji ? `${emoji} ` : "") + name;
	});
	return author + text;
}
