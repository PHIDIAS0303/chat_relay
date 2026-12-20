import type {ApplicationEmoji, EmojiSession} from "../discord/index.js";
import type {CatalogTile} from "./exportedIcons.js";
import {compare} from "./iconDiff.js";
import type {IconPack} from "./iconPack.js";
import {bindingKey, IconRegistry, type Registry} from "./iconRegistry.js";
import {GRAPHICS_REVISION, ICON_CAPACITY, type IconReport} from "./iconReport.js";
import {itemLabel} from "./items.js";

interface Inventory {
	applicationId: string | null;
	data?: Registry;
	remote?: ApplicationEmoji[];
	steps: string[];
}

/** Keep failures independent. Never put raw Discord or filesystem errors on the control link. */
export async function readInventory(directory: string, session?: EmojiSession): Promise<Inventory> {
	if (!session) { return {applicationId: null, steps: ["Connect the Discord bot and refresh."]}; }
	const result: Inventory = {applicationId: session.applicationId, steps: []};
	try {
		result.data = await new IconRegistry(directory, session.applicationId).read();
	} catch {
		result.steps.push("Check the controller registry file and restore a valid backup for this application.");
	}
	try {
		result.remote = await session.list();
	} catch {
		result.steps.push("Check Discord application access and retry the inventory read.");
	}
	return result;
}

function baseReport(instanceId: number | undefined, pack: IconPack | undefined, inventory: Inventory): IconReport {
	const {applicationId, data, remote} = inventory;
	const steps = [...inventory.steps];
	return {
		...(instanceId === undefined ? {} : {instanceId}), packId: pack?.id ?? null, packName: pack?.name ?? null,
		exportedAt: pack?.exportManifest?.exportedAt ?? null, checkedAt: Date.now(), applicationId,
		used: remote?.length ?? null, remaining: remote ? Math.max(0, ICON_CAPACITY - remote.length) : null,
		pending: data?.icons.filter(icon => icon.emojiId === null).length ?? null,
		usable: null, unique: null, creates: null, counts: null, steps, exitCode: 2,
		sheet: null, revision: null, qualities: [], rows: [],
	};
}

function classify(digest: string | undefined, bound: string | undefined, verified?: Map<string, ApplicationEmoji>) {
	if (!digest) { return "unavailable"; }
	if (!verified) { return "unknown"; }
	if (!bound) { return "new"; }
	if (bound !== digest) { return "changed"; }
	return verified.has(digest) ? "unchanged" : "missing";
}

function addQualities(report: IconReport, tiles: CatalogTile[]) {
	// Tier sprites are inputs to the compositor. Legacy standalone uploads remain untouched.
	for (const {ref, label, x, y, digest} of tiles) {
		if (ref.category === "quality" && ref.id !== "normal" && /^[A-Za-z0-9_.-]{1,128}$/.test(ref.id)
			&& digest) {
			report.qualities.push({id: ref.id, label, x, y});
		}
	}
}

function inventorySheet(pack: IconPack, revision?: string) {
	// Mixed sources have no shared coordinate system. Request only visible thumbnails for them.
	return revision && GRAPHICS_REVISION.test(revision) ? null : pack.exportManifest?.assets.spritesheet ?? null;
}

export function inspectIcons(instanceId: number | undefined, pack: IconPack | undefined,
	tiles: CatalogTile[] | undefined, inventory: Inventory, revision: string | undefined): IconReport {
	const report = baseReport(instanceId, pack, inventory);
	const {steps} = report;
	const {data, remote} = inventory;
	if (!tiles || !pack) {
		steps.push(instanceId === undefined
			? "Refresh the mod pack list or export the pack with item or location images."
			: "Check the instance and export its effective mod pack with item or location images.");
		return report;
	}
	addQualities(report, tiles);
	tiles = tiles.filter(tile => tile.ref.category !== "quality");
	const usable = tiles.filter(tile => tile.digest);
	report.sheet = inventorySheet(pack, revision);
	report.revision = revision ?? null;
	report.usable = usable.length;
	report.unique = new Set(usable.map(tile => tile.digest)).size;
	if (usable.length !== tiles.length) { steps.push("Re-export the pack to restore unavailable tiles."); }
	const diff = data && remote ? compare(tiles, data, remote) : undefined;
	const bindings = new Map(data?.bindings.filter(b => b.packId === pack.id).map(b => [bindingKey(pack.id, b), b]));
	const counts = {new: 0, unchanged: 0, changed: 0, missing: 0, unavailable: 0, unused: 0};
	for (const [i, {ref, digest, label, x, y}] of tiles.entries()) {
		const key = bindingKey(pack.id, ref);
		const binding = bindings.get(key);
		bindings.delete(key);
		const state = classify(digest, binding?.digest, diff?.verified);
		if (state !== "unknown") { counts[state] += 1; }
		const emojiId = state === "unchanged" && digest ? diff?.verified.get(digest)?.id : undefined;
		report.rows.push({...ref, label, x, y, state, emojiId, conflict: diff?.rows[i].action === "conflict"});
	}
	if (!diff || !usable.length) { return report; }
	for (const {category, id, quality} of bindings.values()) {
		if (category === "quality") { continue; }
		report.rows.push({category, id, quality,
			label: itemLabel(new Map(), category, id), state: "unused", conflict: false});
		counts.unused += 1;
	}
	report.counts = counts;
	report.creates = diff.creates.size;
	addGuidance(report, counts, diff.remaining, diff.creates.size);
	report.exitCode = steps.length ? 1 : 0;
	return report;
}

function addGuidance(
	report: IconReport, counts: NonNullable<IconReport["counts"]>, remaining: number, creates: number,
) {
	const {steps} = report;
	if (report.pending || report.rows.some(row => row.conflict)) {
		steps.push("Check unresolved creates and name conflicts in Discord before retrying.");
	}
	if (counts.missing || counts.changed) { steps.push("Review changed or missing mappings before syncing."); }
	if (!remaining || creates > remaining) {
		steps.push("Check application capacity. Reuse existing images or select fewer new icons.");
	}
	// New prototypes are opt-in. Unused bindings are retained and never pruned.
}
