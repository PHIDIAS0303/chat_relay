import type {ApplicationEmoji, EmojiSession} from "../discord/index.js";
import type {AppNameChange} from "../index.js";
import type {CatalogTile} from "./exportedIcons.js";
import {compare, isBaseIcon, prototypeName, takenNames} from "./iconDiff.js";
import {retryEmojiLimit} from "./iconDoctor.js";
import {bindingKey, type IconRegistry, type Registry} from "./iconRegistry.js";
import {emojiName} from "./iconTiles.js";

type Entry = Registry["icons"][number];

/** Only current, bound base artwork is eligible. The first binding names shared pixels once. */
export function appNamePlan(data: Registry, remote: ApplicationEmoji[], tiles: CatalogTile[],
	packId: number, restore: boolean) {
	if (data.serverId || new Set(remote.map(e => e.id)).size !== remote.length) {
		throw new Error("Ambiguous app inventory");
	}
	const {verified} = compare([], data, remote);
	const names = takenNames(data, remote);
	const active = new Map(tiles.filter(tile => isBaseIcon(tile.ref))
		.map(tile => [bindingKey(packId, tile.ref), tile.digest]));
	const icons = new Map(data.icons.map(icon => [icon.digest, icon]));
	const plan = new Map<string, AppNameChange>();
	for (const ref of data.bindings) {
		if (ref.packId !== packId || active.get(bindingKey(packId, ref)) !== ref.digest) { continue; }
		const emoji = verified.get(ref.digest);
		if (!emoji || emoji.canRename === false || plan.has(emoji.id)) { continue; }
		const entry = icons.get(ref.digest)!;
		if (!entry.pendingName && (restore ? !entry.migrated : entry.name)) { continue; }
		const name = targetName(entry, restore) ?? prototypeName(ref, names);
		if (remote.some(e => e.id !== emoji.id && e.name.toLowerCase() === name)) {
			throw new Error("Reserved target name is in use");
		}
		plan.set(emoji.id, {id: emoji.id, oldName: emoji.name, name});
		names.add(name);
	}
	return plan;
}

function targetName(entry: Entry, restore: boolean) {
	if (restore) { return emojiName(entry.digest); }
	// Either direction may have been interrupted after Discord accepted the change.
	return entry.name ?? entry.pendingName;
}

function verifyTarget(remote: ApplicationEmoji[], {id, oldName, name}: AppNameChange) {
	const matches = remote.filter(e => e.id === id);
	const current = matches[0];
	if (matches.length !== 1 || current.name !== oldName || current.usable === false || current.canRename === false
		|| remote.some(e => e.id !== id && e.name.toLowerCase() === name)) {
		throw new Error("App emoji changed");
	}
}

/** Journal the intended name before the PATCH. An interrupted write can be resolved only by exact ID. */
export async function applyAppNames(session: EmojiSession, registry: IconRegistry, data: Registry,
	changes: AppNameChange[], restore: boolean, check: () => void) {
	for (const change of changes) {
		const {id, oldName, name} = change;
		const entry = data.icons.find(icon => icon.emojiId === id)!;
		check();
		await retryEmojiLimit(async () => {
			const remote = await session.list();
			verifyTarget(remote, change);
			check();
			if (oldName === name) { return; }
			// On a reversal the existing intent already records the two possible
			// names. Keep both until Discord confirms which one survived.
			if (!entry.pendingName) {
				entry.pendingName = name;
				await registry.write(data);
				check();
			}
			const updated = await session.rename!(id, name);
			if (updated.id !== id || updated.name !== name) { throw new Error("Unconfirmed app emoji rename"); }
		}, check);
		if (restore) {
			delete entry.name;
			delete entry.migrated;
		} else {
			entry.name = name;
			entry.migrated = true;
		}
		delete entry.pendingName;
		await registry.write(data);
	}
}
