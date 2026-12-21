import type {ApplicationEmoji} from "../discord/index.js";
import type {IconRef, Registry} from "./iconRegistry.js";
import {emojiName} from "./iconTiles.js";
import {ICON_CAPACITY} from "./iconReport.js";
import {RESERVED_EMOJI_NAME} from "../index.js";

type Tile = {ref: IconRef; digest?: string};
type Action = "create" | "retry" | "reuse" | "conflict" | "unavailable";
type Row = IconRef & {action: Action};

/** Legacy badges stay in the journal but are never selectable or displayed. */
export function isBaseIcon(ref: IconRef) {
	return ref.category !== "quality" && ref.quality === undefined;
}

// Internal Factorio placeholders reuse chest art. Existing bindings remain valid in chat.
const hiddenItems = new Set(["simple-entity-with-force", "simple-entity-with-owner"]);
export function isCatalogIcon(ref: IconRef) {
	return isBaseIcon(ref) && !(ref.category === "item" && hiddenItems.has(ref.id));
}

/** Keep stable prototype IDs readable, including modded IDs outside Discord's alphabet and length. */
export function prototypeName({id}: IconRef, taken: ReadonlySet<string>) {
	const slug = id.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
	const base = slug.length >= 2 ? slug : `item_${slug || "icon"}`;
	for (let n = 1; ; n++) {
		const suffix = n === 1 ? "" : `_${n}`;
		const candidate = base.slice(0, 32 - suffix.length).replace(/_+$/, "") + suffix;
		if (!taken.has(candidate) && !RESERVED_EMOJI_NAME.test(candidate)) { return candidate; }
	}
}

export function takenNames(data: Registry, inventory: ApplicationEmoji[]) {
	const names = new Set(inventory.map(entry => entry.name.toLowerCase()));
	for (const entry of data.icons) {
		if (entry.name) { names.add(entry.name); }
		if (entry.pendingName) { names.add(entry.pendingName); }
	}
	return names;
}

function reusableName(previous: Registry["icons"][number] | undefined, data: Registry, live: Set<string>) {
	const prior = previous?.name;
	if (!prior || live.has(prior) || RESERVED_EMOJI_NAME.test(prior)) { return undefined; }
	const reserved = data.icons.some(e => e !== previous && (e.name === prior || e.pendingName === prior));
	return reserved ? undefined : prior;
}

function verifyIcons(data: Registry, byId: Map<string, ApplicationEmoji>) {
	const verified = new Map<string, ApplicationEmoji>();
	for (const {digest, emojiId, name, pendingName} of data.icons) {
		const remote = emojiId && byId.get(emojiId);
		if (remote && remote.usable !== false && (remote.name === (name ?? emojiName(digest))
			|| remote.name === pendingName)) {
			verified.set(digest, remote);
		}
	}
	return verified;
}

export function compare<T extends Tile>(tiles: T[], data: Registry, inventory: ApplicationEmoji[],
	remaining = Math.max(0, ICON_CAPACITY - inventory.length)) {
	const byId = new Map(inventory.map(entry => [entry.id, entry]));
	const names = takenNames(data, inventory);
	const liveNames = new Set(inventory.map(entry => entry.name.toLowerCase()));
	const recorded = new Map(data.icons.map(icon => [icon.digest, icon]));
	const creates = new Map<string, T & {name: string}>();
	const verified = verifyIcons(data, byId);
	const rows: Row[] = [];
	for (const tile of tiles) {
		const {ref, digest} = tile;
		let action: Action = "unavailable";
		if (digest) {
			const previous = recorded.get(digest);
			const id = previous?.emojiId;
			const remote = id && byId.get(id);
			// A lost create must keep its original name, even if the next request uses a different alias.
			const retryName = id === null ? previous?.name ?? emojiName(digest) : undefined;
			if (verified.has(digest) || creates.has(digest)) {
				action = "reuse";
			} else if (remote || previous?.pendingName || (retryName && liveNames.has(retryName))) {
				// A name alone cannot establish ownership after a lost response.
				action = "conflict";
			} else {
				action = id === null ? "retry" : "create";
				const name = retryName ?? reusableName(previous, data, liveNames) ?? prototypeName(ref, names);
				creates.set(digest, {...tile, name});
				names.add(name);
			}
		}
		rows.push({...ref, action});
	}
	return {rows, creates, verified, remaining};
}
