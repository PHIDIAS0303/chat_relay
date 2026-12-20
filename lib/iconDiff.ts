import type {ApplicationEmoji} from "../discord/index.js";
import type {IconRef, Registry} from "./iconRegistry.js";
import {emojiName} from "./iconTiles.js";
import {ICON_CAPACITY} from "./iconReport.js";

type Tile = {ref: IconRef; digest?: string};
type Action = "create" | "retry" | "reuse" | "conflict" | "unavailable";
type Row = IconRef & {action: Action};

/** Legacy badges stay in the journal but are never selectable or displayed. */
export function isBaseIcon(ref: IconRef) {
	return ref.category !== "quality" && ref.quality === undefined;
}

function serverName({id}: IconRef, digest: string) {
	const slug = id.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 23).replace(/^_+|_+$/g, "");
	return `${slug || "icon"}_${digest.slice(0, 8)}`;
}

export function compare<T extends Tile>(tiles: T[], data: Registry, inventory: ApplicationEmoji[],
	remaining = Math.max(0, ICON_CAPACITY - inventory.length)) {
	const byId = new Map(inventory.map(entry => [entry.id, entry]));
	const names = new Set(inventory.map(entry => (data.serverId ? entry.name.toLowerCase() : entry.name)));
	const recorded = new Map(data.icons.map(icon => [icon.digest, icon]));
	const creates = new Map<string, T & {name: string}>();
	const verified = new Map<string, ApplicationEmoji>();
	for (const {digest, emojiId, name} of data.icons) {
		const remote = emojiId && byId.get(emojiId);
		if (remote && remote.usable !== false && remote.name === (name ?? emojiName(digest))) {
			verified.set(digest, remote);
		}
	}
	const rows: Row[] = [];
	for (const tile of tiles) {
		const {ref, digest} = tile;
		let action: Action = "unavailable";
		if (digest) {
			const previous = recorded.get(digest);
			const id = previous?.emojiId;
			const name = previous?.name ?? (data.serverId ? serverName(ref, digest) : emojiName(digest));
			const remote = id && byId.get(id);
			if (verified.has(digest) || creates.has(digest)) {
				action = "reuse";
			} else if (remote || names.has(name)) {
				// A name alone cannot establish ownership after a lost response.
				action = "conflict";
			} else {
				action = id === null ? "retry" : "create";
				creates.set(digest, {...tile, name});
				names.add(name);
			}
		}
		rows.push({...ref, action});
	}
	return {rows, creates, verified, remaining};
}
