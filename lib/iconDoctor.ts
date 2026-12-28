import {createHash} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
import {EmojiRateLimit, type ApplicationEmoji, type EmojiSession} from "../discord/index.js";
import type {EmojiCatalog} from "./exportedIcons.js";
import {isDiscordId} from "./channels.js";
import {reasonOf, type ChangedText} from "./diagnostics.js";
import {compare, isCatalogIcon} from "./iconDiff.js";
import type {IconPack} from "./iconPack.js";
import {bindingKey, IconRegistry, type Registry} from "./iconRegistry.js";
import {ICON_CAPACITY, type IconReport} from "./iconReport.js";
import {itemLabel} from "./items.js";

export interface RemoteInventory {
	remote: ApplicationEmoji[];
	server?: IconReport["server"];
	used: number;
	remaining: number;
}

interface Inventory extends Partial<RemoteInventory> {
	applicationId: string | null;
	data?: Registry;
	steps: string[];
}

/** Only a definite rate limit is safe to retry. A preflight and its create share this budget. */
export async function retryEmojiLimit<T>(request: () => Promise<T>, check: () => void, signal?: AbortSignal) {
	for (let attempt = 0; ; attempt++) {
		signal?.throwIfAborted();
		check();
		try {
			return await request();
		} catch (err) {
			if (!(err instanceof EmojiRateLimit) || attempt >= 2
				|| !(err.retryAfterMs >= 0 && err.retryAfterMs <= 30_000)) {
				throw err;
			}
			await wait(err.retryAfterMs, undefined, {signal});
		}
	}
}

function hasUniqueIds(emojis: ApplicationEmoji[]) {
	return Array.isArray(emojis) && new Set(emojis.map(entry => entry.id)).size === emojis.length;
}

/** Server capacity counts static slots, but even unavailable and animated emojis reserve names. */
export async function fetchInventory(session: EmojiSession, serverId?: string): Promise<RemoteInventory> {
	if (serverId === undefined) {
		const remote = await session.list();
		if (!hasUniqueIds(remote)) { throw new Error("Invalid application inventory"); }
		return {remote, used: remote.length, remaining: Math.max(0, ICON_CAPACITY - remote.length)};
	}
	if (!isDiscordId(serverId) || !session.server) { throw new Error("Server emojis unavailable"); }
	const {id, name, applicationId, capacity, used, canCreate, emojis} = await session.server.inventory(serverId);
	if (id !== serverId || applicationId !== session.applicationId || !name || typeof canCreate !== "boolean"
		|| !Number.isSafeInteger(capacity) || capacity < 0 || !Number.isSafeInteger(used) || used < 0
		|| !hasUniqueIds(emojis)) {
		throw new Error("Invalid server inventory");
	}
	return {
		server: {id, name, capacity, canCreate}, remote: emojis.map(entry => ({...entry})),
		used, remaining: Math.max(0, capacity - used),
	};
}

/** Keep failures independent. Never put raw Discord or filesystem errors on the control link, only in the log. */
export async function readInventory(directory: string, session: EmojiSession | undefined, serverId: string | undefined,
	check: () => void, unread: ChangedText<string>): Promise<Inventory> {
	if (!session) { return {applicationId: null, steps: ["Connect the Discord bot and refresh."]}; }
	const result: Inventory = {applicationId: session.applicationId, steps: []};
	const scope = serverId ? `server ${serverId}, ` : "";
	const failed = (key: string, step: string, err: unknown) => {
		result.steps.push(step);
		unread.report(key, `[Chat Relay] ${step} Reason: ${scope}${reasonOf(err)}`);
	};
	try {
		result.data = await new IconRegistry(directory, session.applicationId, serverId).read();
		unread.forget(`${scope}registry`);
	} catch (err) {
		failed(`${scope}registry`,
			"Check the controller registry file and restore a valid backup for this destination.", err);
	}
	try {
		Object.assign(result, await retryEmojiLimit(() => fetchInventory(session, serverId), check));
		unread.forget(`${scope}inventory`);
	} catch (err) {
		failed(`${scope}inventory`, serverId === undefined
			? "Check Discord application access and retry the inventory read."
			: "Check the bot’s access to this Discord server and refresh.", err);
	}
	return result;
}

function baseReport(instanceId: number | undefined, pack: IconPack | undefined, inventory: Inventory): IconReport {
	const {applicationId, data, server, used, remaining} = inventory;
	const steps = [...inventory.steps];
	return {
		...(instanceId === undefined ? {} : {instanceId}), packId: pack?.id ?? null, packName: pack?.name ?? null,
		checkedAt: Date.now(), applicationId,
		server, used: used ?? null, remaining: remaining ?? null,
		pending: data?.icons.filter(icon => icon.emojiId === null).length ?? null,
		usable: null, unique: null, creates: null, counts: null, steps, exitCode: 2,
		revision: null, qualities: [], rows: [],
	};
}

function classify(digest: string | undefined, bound: string | undefined, verified?: Map<string, ApplicationEmoji>) {
	if (!digest) { return "unavailable"; }
	if (!verified) { return "unknown"; }
	if (!bound) { return "new"; }
	if (bound !== digest) { return "changed"; }
	return verified.has(digest) ? "unchanged" : "missing";
}

/** One Discord slot can back several prototypes across packs, including older bindings. */
export function removalImpacts(data: Registry, remote: ApplicationEmoji[]) {
	const writable = new Map<string, boolean>();
	for (const entry of remote) {
		const allowed = data.serverId ? entry.canRename === true : entry.canRename !== false;
		writable.set(entry.id, !writable.has(entry.id) && allowed);
	}
	const groups = new Map<string, Registry["bindings"]>();
	for (const binding of data.bindings) {
		const group = groups.get(binding.digest) ?? [];
		group.push(binding);
		groups.set(binding.digest, group);
	}
	const impacts = new Map<string, NonNullable<IconReport["rows"][number]["removal"]>>();
	for (const {digest, emojiId, pendingName} of data.icons) {
		const group = groups.get(digest);
		if (!emojiId || pendingName || !group || !writable.get(emojiId)) { continue; }
		const keys = group.map(row => bindingKey(row.packId, row)).sort();
		impacts.set(emojiId, {
			entries: group.length, packs: new Set(group.map(row => row.packId)).size,
			fingerprint: createHash("sha256").update(JSON.stringify([digest, keys])).digest("hex"),
		});
	}
	return impacts;
}

function addRemovalImpacts(report: IconReport, {data, remote}: Inventory) {
	if (report.instanceId !== undefined || !data || !remote) { return; }
	const impacts = removalImpacts(data, remote);
	for (const row of report.rows) {
		if (row.emojiId) { row.removal = impacts.get(row.emojiId); }
	}
}

function imageInfo(groups: Map<string, number>, digest?: string, verified?: Map<string, ApplicationEmoji>) {
	if (!digest) { return {}; }
	if (!groups.has(digest)) { groups.set(digest, groups.size); }
	return {imageGroup: groups.get(digest), reusable: verified?.has(digest) || undefined};
}

export function inspectIcons(instanceId: number | undefined, pack: IconPack | undefined,
	catalog: EmojiCatalog | undefined, inventory: Inventory): IconReport {
	const report = baseReport(instanceId, pack, inventory);
	const {steps} = report;
	const {data, remote} = inventory;
	if (!catalog || !pack) {
		steps.push("No artwork catalog for this mod pack. Text and emojis already added keep working. " +
			"Set up the Asset Library for the default mod pack to check or add icons.");
		return report;
	}
	const tiles = catalog.entries.filter(tile => isCatalogIcon(tile.ref));
	const usable = tiles.filter(tile => tile.digest);
	report.revision = catalog.revision;
	report.usable = usable.length;
	report.unique = new Set(usable.map(tile => tile.digest)).size;
	if (usable.length !== tiles.length) {
		steps.push("Some artwork is unavailable. Check the Asset Library status for the default mod pack.");
	}
	const diff = data && remote ? compare(tiles, data, remote, inventory.remaining) : undefined;
	const bindings = new Map(data?.bindings.filter(b => b.packId === pack.id && isCatalogIcon(b))
		.map(b => [bindingKey(pack.id, b), b]));
	const counts = {new: 0, unchanged: 0, changed: 0, missing: 0, unavailable: 0, unused: 0};
	// Opaque within this report. No additional image reads or client-side pixel comparisons.
	const groups = new Map<string, number>();
	for (const [i, {ref, digest, label}] of tiles.entries()) {
		const key = bindingKey(pack.id, ref);
		const binding = bindings.get(key);
		bindings.delete(key);
		const state = classify(digest, binding?.digest, diff?.verified);
		if (state !== "unknown") { counts[state] += 1; }
		// A changed entry still holds the slot of its old image, so name that emoji and let it be removed.
		const emoji = binding && diff?.verified.get(binding.digest);
		report.rows.push({...ref, label, state, ...imageInfo(groups, digest, diff?.verified),
			emojiId: emoji?.id, emojiName: emoji?.name,
			conflict: diff?.rows[i].action === "conflict"});
	}
	if (!diff || !usable.length) { return report; }
	for (const {category, id, digest} of bindings.values()) {
		// Previously linked effects still count toward removal impact, but are not unused objects.
		if (category === "entity" && catalog.effects.has(id)) { continue; }
		const emoji = diff.verified.get(digest);
		report.rows.push({category, id, label: itemLabel(new Map(), category, id), state: "unused",
			emojiId: emoji?.id, emojiName: emoji?.name, conflict: false});
		counts.unused += 1;
	}
	addRemovalImpacts(report, inventory);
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
	if (report.instanceId !== undefined && (!remaining || creates > remaining)) {
		steps.push("Check emoji capacity. Reuse existing images or select fewer new icons.");
	}
	// New prototypes are opt-in. Unused bindings are retained and never pruned.
}
