import type {ApplicationEmoji} from "../discord/index.js";
import type {IconRef, Registry} from "./iconRegistry.js";
import {emojiName} from "./iconTiles.js";
import {ICON_CAPACITY} from "./iconReport.js";

type Tile = {ref: IconRef; digest?: string};
type Action = "create" | "retry" | "reuse" | "conflict" | "unavailable";
type Row = IconRef & {action: Action};

export function compare<T extends Tile>(tiles: T[], data: Registry, inventory: ApplicationEmoji[]) {
	const byId = new Map(inventory.map(entry => [entry.id, entry]));
	const names = new Set(inventory.map(entry => entry.name));
	const recorded = new Map(data.icons.map(icon => [icon.digest, icon.emojiId]));
	const creates = new Map<string, T>();
	const verified = new Map<string, ApplicationEmoji>();
	for (const {digest, emojiId} of data.icons) {
		const remote = emojiId && byId.get(emojiId);
		if (remote && remote.name === emojiName(digest)) { verified.set(digest, remote); }
	}
	const rows: Row[] = [];
	for (const tile of tiles) {
		const {ref, digest} = tile;
		let action: Action = "unavailable";
		if (digest) {
			const id = recorded.get(digest);
			const remote = id && byId.get(id);
			if (verified.has(digest)) {
				action = "reuse";
			} else if (remote || names.has(emojiName(digest))) {
				// A name alone cannot establish ownership after a lost response.
				action = "conflict";
			} else if (creates.has(digest)) {
				action = "reuse";
			} else {
				action = id === null ? "retry" : "create";
				creates.set(digest, tile);
			}
		}
		rows.push({...ref, action});
	}
	const remaining = Math.max(0, ICON_CAPACITY - inventory.length);
	return {rows, creates, verified, remaining};
}
