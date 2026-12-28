import {createHash, randomUUID} from "node:crypto";
import {readdir} from "node:fs/promises";
import {ValidationError} from "@clusterio/lib";
import type {ApplicationEmoji, EmojiSession} from "../discord/index.js";
import {
	EMOJI_NAME, NAME_BATCH, RESERVED_EMOJI_NAME, type AppEmojiNamesRequest,
	type RemoveAppIconRequest, type RemoveEmojiRequest, type RemoveServerIconRequest, type RenameEmojiRequest,
} from "../index.js";
import {appNamePlan, applyAppNames} from "./appEmojiNames.js";
import {isDiscordId} from "./channels.js";
import {ChangedText, reasonOf} from "./diagnostics.js";
import type {exportedIconLookup} from "./exportedIcons.js";
import type {IconPack} from "./iconPack.js";
import {bindingKey, IconRegistry, validateRef, type IconRef, type Registry} from "./iconRegistry.js";
import {emojiName, uploadPng} from "./iconTiles.js";
import {Serial} from "./serial.js";
import {ICON_CAPACITY as CAPACITY, type IconTarget} from "./iconReport.js";
import {compare, isBaseIcon, isCatalogIcon} from "./iconDiff.js";
import {
	removalImpacts, fetchInventory, inspectIcons, readInventory, retryEmojiLimit, type RemoteInventory,
} from "./iconDoctor.js";

const REVIEW_MS = 5 * 60_000;
const INVENTORY_MS = 5 * 60_000;

interface IconContext {
	directory: string;
	session(): EmojiSession | undefined;
	pack(instanceId: number): IconPack | undefined;
	packById(packId: number): IconPack | undefined;
	mayManage(operator: string, target: IconTarget, serverId?: string): boolean;
	/** The controller log. */
	warn(text: string): void;
}

type Images = ReturnType<typeof exportedIconLookup>;
type Catalog = Awaited<ReturnType<Images["catalog"]>>;
type Revisions = Map<string, string | undefined>;

// Only a current, verified binding in this pack can authorize another object with identical artwork.
function linkMatching(data: Registry, packId: number, catalog: NonNullable<Catalog>,
	verified: ReadonlyMap<string, ApplicationEmoji>) {
	const bound = new Map(data.bindings.filter(row => row.packId === packId)
		.map(row => [bindingKey(packId, row), row.digest]));
	const pending = new Set(data.icons.filter(icon => icon.pendingName).map(icon => icon.digest));
	const sources = new Set<string>();
	const candidates = [];
	for (const {ref, digest} of catalog.entries) {
		if (!digest || !isCatalogIcon(ref) || !verified.has(digest) || pending.has(digest)) { continue; }
		const current = bound.get(bindingKey(packId, ref));
		if (current === digest) { sources.add(digest); }
		if (!current) { candidates.push({packId, ...ref, digest, revision: catalog.revision}); }
	}
	for (const binding of candidates) {
		if (sources.has(binding.digest)) { data.bindings.push(binding); }
	}
}

interface VerifiedIcons {
	generation: symbol;
	until: number;
	entries: Map<string, {emoji: ApplicationEmoji; revision?: string; digest: string}>;
}

interface Review {
	id: string;
	total: number;
	generation: symbol;
	target: IconTarget;
	packId: number;
	serverId?: string;
	serverName?: string;
	selection: IconRef[];
	expires: number;
	fingerprint: string;
}

function validateSelection(ref: IconRef) {
	validateRef(ref);
	if (!isCatalogIcon(ref)) { throw new Error("Invalid icon reference"); }
}

function inventoryKey({server, used, remote}: RemoteInventory) {
	const entries = remote.map(({id, name, usable}) => [id, name, usable !== false]).sort();
	return JSON.stringify([server, used, entries]);
}

function recordCreated(emoji: ApplicationEmoji, name: string, inventory: RemoteInventory) {
	if (emoji.name !== name || emoji.usable === false || !isDiscordId(emoji.id)
		|| inventory.remote.some(item => item.id === emoji.id)) {
		throw new Error("Unexpected created emoji");
	}
	if (inventory.server) {
		inventory.remote.push({...emoji});
		inventory.used += 1;
		inventory.remaining -= 1;
	}
}

/** Include older bots' journals on this server. A pending upload still reserves its generated name. */
async function protectedEmojis(directory: string, applicationId: string, serverId?: string) {
	const apps = new Set([applicationId]);
	if (serverId) {
		for (const filename of await readdir(directory)) {
			const match = /^chat-relay-icons-(\d{17,19})-(\d{17,19})\.json$/.exec(filename);
			if (match?.[2] === serverId) { apps.add(match[1]); }
		}
	}
	const ids = new Set<string>();
	const names = new Set<string>();
	for (const app of apps) {
		const {icons} = await new IconRegistry(directory, app, serverId).read();
		for (const icon of icons) {
			if (icon.emojiId) { ids.add(icon.emojiId); }
			names.add((icon.name ?? emojiName(icon.digest)).toLowerCase());
			if (icon.pendingName) { names.add(icon.pendingName.toLowerCase()); }
		}
	}
	const reserved = (name: string) => names.has(name.toLowerCase()) || RESERVED_EMOJI_NAME.test(name);
	return {ids, reserved};
}

async function renameInventory(session: EmojiSession, serverId?: string) {
	if (serverId === undefined) {
		if (!session.rename) { throw new Error("App emoji rename unavailable"); }
		return {
			remote: await session.list(), serverName: undefined, canRename: true, rename: session.rename.bind(session),
			remove: session.remove?.bind(session),
		};
	}
	if (!isDiscordId(serverId) || !session.server?.rename) { throw new Error("Server emoji rename unavailable"); }
	const result = await session.server.inventory(serverId);
	if (result.id !== serverId || result.applicationId !== session.applicationId) {
		throw new Error("Server changed");
	}
	return {
		remote: result.emojis, serverName: result.name, canRename: result.canRename === true,
		rename: session.server.rename.bind(session.server, serverId),
		remove: session.server.remove?.bind(session.server, serverId),
	};
}

/** One writer per controller, shared by all future CLI and dashboard requests. */
export class IconSync {
	private readonly serial = new Serial();
	private readonly reviews = new Map<string, Review>();
	// Undefined is the bot application. A server check never renews another destination's cache.
	private readonly verified = new Map<string | undefined, VerifiedIcons>();
	private readonly unread = new ChangedText<string>(text => this.context.warn(text));

	constructor(
		private readonly context: IconContext,
		private readonly images: Images,
	) {}

	/** The operator gets a fixed text over the control link. Its cause goes to the log only. */
	private refuse(cause: unknown, text: string): never {
		this.context.warn(`[Chat Relay] ${text} Reason: ${reasonOf(cause)}`);
		throw new ValidationError(text);
	}

	/** Synchronous, fail-closed lookup. No inventory or disk reads in the message path. */
	lookup(instanceId: number, ref: IconRef, serverId?: string) {
		const pack = this.context.pack(instanceId);
		const session = this.context.session();
		if (!pack || pack.isDeleted || !session) { return undefined; }
		const key = bindingKey(pack.id, {category: ref.category, id: ref.id});
		const find = (id?: string) => {
			const cache = this.verified.get(id);
			if (cache?.generation !== session.generation || Date.now() >= cache.until) { return undefined; }
			const found = cache.entries.get(key);
			return found && found.revision === this.images.revision(pack) ? {...found.emoji} : undefined;
		};
		return serverId ? find(serverId) ?? find() : find();
	}

	async registeredServers(): Promise<string[]> {
		const session = this.context.session();
		if (!session?.server) { return []; }
		const ids = await IconRegistry.servers(this.context.directory, session.applicationId);
		return session === this.context.session() ? ids : [];
	}

	private async publish(session: EmojiSession, data: Registry, verified: Map<string, ApplicationEmoji>,
		revisions: Revisions = new Map(), inspected = new Set<number | undefined>()) {
		// Read every other pack first. Only a pack that really has no catalog keeps its earlier approval.
		for (const packId of new Set(data.bindings.map(ref => ref.packId))) {
			if (!inspected.has(packId)) { await this.images.prepare(this.resolve({packId})); }
		}
		if (session !== this.context.session()) { return; }
		const cache = this.verified.get(data.serverId);
		const previous = cache?.generation === session.generation ? cache.entries : undefined;
		const entries: VerifiedIcons["entries"] = new Map();
		for (const ref of data.bindings) {
			if (!isBaseIcon(ref)) { continue; }
			const emoji = verified.get(ref.digest);
			if (!emoji) { continue; }
			const key = bindingKey(ref.packId, ref);
			if (inspected.has(ref.packId) && !revisions.has(key)) { continue; }
			const old = previous?.get(key);
			// A pack without a catalog has no current revision. Its journal can still name an old export.
			const saved = this.images.revision(this.context.packById(ref.packId)) && ref.revision;
			const known = old?.digest === ref.digest ? old.revision : saved;
			const revision = revisions.has(key) ? revisions.get(key) : known;
			entries.set(key, {emoji: {...emoji}, revision, digest: ref.digest});
		}
		if (!entries.size) { this.verified.delete(data.serverId); return; }
		this.verified.set(data.serverId, {generation: session.generation, until: Date.now() + INVENTORY_MS, entries});
	}

	/**
	 * With a catalog, a binding is usable only while its pixels still match. Without one there is nothing to
	 * compare, so keep the emoji the operator approved for this pack. The undefined revision ends that trust
	 * once a catalog has been read, until its pixels are checked.
	 */
	private approve(pack: IconPack | undefined, data: Registry | undefined, catalog: Catalog, revisions: Revisions) {
		if (!pack || pack.isDeleted) { return; }
		const revision = this.images.revision(pack);
		const current = catalog && new Map(catalog.entries.map(row => [bindingKey(pack.id, row.ref), row.digest]));
		for (const binding of data?.bindings ?? []) {
			if (binding.packId !== pack.id) { continue; }
			const key = bindingKey(pack.id, binding);
			if (revision === undefined || current?.get(key) === binding.digest) { revisions.set(key, revision); }
		}
	}

	private resolve(target: IconTarget) {
		if (typeof target === "number") { return this.context.pack(target); }
		const pack = this.context.packById(target.packId);
		return pack && !pack.isDeleted && pack.id === target.packId ? pack : undefined;
	}

	async doctor(target: IconTarget, serverId?: string) {
		const [report] = await this.scan([target], serverId);
		// Only pack reports feed the picker. Background scans and upload plans need no tab artwork.
		if (typeof target !== "number" && report.revision) {
			const layout = await this.images.layout(this.resolve(target), report.revision);
			if (layout) { report.layout = layout; }
		}
		return report;
	}

	/** Only a fresh, exact subset of the verified application plan can be applied. */
	names(checkAccess: () => void, {applicationId, packId, restore, changes}: AppEmojiNamesRequest) {
		const session = this.context.session();
		const target = {packId};
		return this.serial.run(async () => {
			const pack = this.resolve(target);
			const revision = await this.images.prepare(pack);
			if (!pack || !revision || !session?.rename || session.applicationId !== applicationId) {
				throw new ValidationError("Check the connected application and default mod pack catalog.");
			}
			const check = () => {
				checkAccess();
				this.checkSession(session);
				if (this.images.revision(this.resolve(target)) !== revision) { throw new Error("Export changed"); }
			};
			const registry = new IconRegistry(this.context.directory, applicationId);
			const inventory = () => retryEmojiLimit(() => session.list(), check);
			try {
				check();
				const [data, remote, catalog] = await Promise.all([
					registry.read(), inventory(), this.images.catalog(pack),
				]);
				check();
				if (catalog?.revision !== revision) { throw new Error("Missing export"); }
				const plan = appNamePlan(data, remote, catalog.entries, pack.id, restore);
				if (!changes) { return [...plan.values()]; }
				const ids = new Set(changes.map(e => e.id));
				if (!changes.length || changes.length > NAME_BATCH || ids.size !== changes.length
					|| changes.some(({id, oldName, name}) => {
						const expected = plan.get(id);
						return !expected || expected.oldName !== oldName || expected.name !== name;
					})) {
					throw new Error("Plan changed");
				}
				await applyAppNames(session, registry, data, changes, restore, check);
				const latest = await inventory();
				check();
				const {verified} = compare([], data, latest);
				const results = new Map([...verified.values()].map(e => [e.id, e.name]));
				if (changes.some(e => results.get(e.id) !== e.name)) { throw new Error("Unverified rename"); }
				await this.publish(session, data, verified);
				return changes;
			} catch (err) {
				if (changes) { this.verified.delete(undefined); }
				return this.refuse(err, "Could not confirm app emoji names. Preview again before retrying.");
			}
		});
	}

	private async externalSnapshot(session: EmojiSession | undefined, check: () => void, serverId?: string) {
		check();
		this.checkSession(session);
		if (!session) { throw new ValidationError("Disconnected bot"); }
		const {applicationId} = session;
		const failed = (err: unknown) => this.refuse(err, "Could not check external emojis. Refresh and try again.");
		const verify = () => { check(); this.checkSession(session); };
		const {remote, canRename, rename, remove, serverName} = await retryEmojiLimit(
			() => renameInventory(session, serverId), verify,
		).catch(failed);
		const {ids, reserved} = await protectedEmojis(this.context.directory, applicationId, serverId).catch(failed);
		check();
		this.checkSession(session);
		if (new Set(remote.map(emoji => emoji.id)).size !== remote.length) { failed(new Error("Duplicate emoji IDs")); }
		const emojis = remote.filter(entry => (
			(serverId ? entry.canRename === true : entry.canRename !== false)
			&& isDiscordId(entry.id) && EMOJI_NAME.test(entry.name) && !ids.has(entry.id) && !reserved(entry.name)
		)).map(({id, name, separateQuota}) => (separateQuota ? {id, name, separateQuota} : {id, name}));
		const result = {applicationId, serverId, serverName, canRename: canRename || emojis.length > 0, emojis};
		return {remote, reserved, result, rename, remove};
	}

	external(check: () => void, serverId?: string) {
		const session = this.context.session();
		return this.serial.run(async () => (await this.externalSnapshot(session, check, serverId)).result);
	}

	private async confirmedExternal(session: EmojiSession | undefined, check: () => void,
		{applicationId, serverId, serverName, id, oldName}: Omit<RemoveEmojiRequest, "constructor">) {
		if (!session || session.applicationId !== applicationId || typeof id !== "string" || !isDiscordId(id)
			|| typeof oldName !== "string" || !EMOJI_NAME.test(oldName)
			|| (serverId !== undefined && (typeof serverId !== "string" || !serverName))) {
			throw new ValidationError("Invalid emoji target");
		}
		const snapshot = await this.externalSnapshot(session, check, serverId);
		const {result} = snapshot;
		if (serverName !== result.serverName || !result.emojis.some(e => e.id === id && e.name === oldName)) {
			throw new ValidationError("Emoji or permissions changed. Refresh and try again.");
		}
		return snapshot;
	}

	/** Re-read both Discord and the journal inside the sync queue. Never repeat an uncertain PATCH. */
	rename(check: () => void, request: RenameEmojiRequest) {
		const session = this.context.session();
		const target = {...request};
		const {id, oldName, name} = target;
		return this.serial.run(async () => {
			if (typeof name !== "string" || oldName === name || !EMOJI_NAME.test(name)) {
				throw new ValidationError("Invalid emoji rename");
			}
			const {remote, reserved, rename} = await this.confirmedExternal(session, check, target);
			if (reserved(name) || remote.some(e => e.id !== id && e.name.toLowerCase() === name.toLowerCase())) {
				throw new ValidationError("Choose an unused emoji name.");
			}
			check();
			this.checkSession(session);
			try {
				const changed = await rename(id, name);
				if (changed.id !== id || changed.name !== name) { throw new Error("Unexpected rename response"); }
				return {id, name};
			} catch (err) {
				return this.refuse(err, "Could not confirm emoji rename. Refresh before trying again.");
			}
		});
	}

	removeAppIcon(check: () => void, request: RemoveAppIconRequest) {
		if ("serverId" in request) { return Promise.reject(new ValidationError("Invalid app emoji target")); }
		return this.removeRegistered(check, request);
	}

	removeServerIcon(check: () => void, request: RemoveServerIconRequest) {
		if (!isDiscordId(request.serverId) || !request.serverName) {
			return Promise.reject(new ValidationError("Invalid server emoji target"));
		}
		return this.removeRegistered(check, request, {id: request.serverId, name: request.serverName});
	}

	/** Verify a single slot and every shared binding again inside the same queue as uploads. */
	private removeRegistered(checkAccess: () => void, request: RemoveAppIconRequest | RemoveServerIconRequest,
		server?: {id: string; name: string}) {
		const serverId = server?.id;
		const session = this.context.session();
		const {applicationId, id, oldName, packId, fingerprint} = request;
		const ref = {...request.ref};
		const target = {packId};
		const remove = server ? session?.server?.remove?.bind(session.server, server.id)
			: session?.remove?.bind(session);
		if (!remove || !session || session.applicationId !== applicationId || !isDiscordId(id)
			|| !EMOJI_NAME.test(oldName) || !fingerprint) {
			return Promise.reject(new ValidationError("Invalid emoji target"));
		}
		return this.serial.run(async () => {
			const check = () => { checkAccess(); this.checkSession(session); };
			check();
			validateSelection(ref);
			if (!this.resolve(target)) { throw new ValidationError("Invalid emoji target"); }
			const registry = new IconRegistry(this.context.directory, applicationId, serverId);
			const [data, inventory] = await Promise.all([
				registry.read(), retryEmojiLimit(() => fetchInventory(session, serverId), check),
			]).catch(err => this.refuse(err, "Could not verify the emoji. Refresh and try again."));
			const {remote} = inventory;
			// The journal identifies the slot. The catalog may already show different artwork for this entry.
			const key = bindingKey(packId, ref);
			const digest = data.bindings.find(b => bindingKey(b.packId, b) === key)?.digest;
			const emoji = digest && compare([], data, remote).verified.get(digest);
			if (inventory.server?.name !== server?.name || !emoji || emoji.id !== id || emoji.name !== oldName
				|| !this.resolve(target)
				|| removalImpacts(data, remote).get(id)?.fingerprint !== fingerprint) {
				throw new ValidationError("Emoji or shared entries changed. Refresh before removing it.");
			}
			check();
			// A lost Discord reply can still mean success. Stop using the ID before sending the only DELETE.
			const entries = this.verified.get(serverId)?.entries;
			if (entries) {
				for (const [cacheKey, entry] of entries) {
					if (entry.emoji.id === id) { entries.delete(cacheKey); }
				}
			}
			try {
				await remove(id);
			} catch (err) {
				this.refuse(err, "Could not confirm emoji removal. Refresh before trying again.");
			}
			data.icons = data.icons.filter(icon => icon.digest !== digest);
			data.bindings = data.bindings.filter(binding => binding.digest !== digest);
			try {
				await registry.write(data);
			} catch (err) {
				this.refuse(err, "Emoji removed. Failed to update the registry. Refresh the list.");
			}
		});
	}

	/** Only inventory reads may retry. A failed DELETE may have already taken effect. */
	remove(check: () => void, request: RemoveEmojiRequest) {
		const session = this.context.session();
		const target = {...request};
		return this.serial.run(async () => {
			const {remove} = await this.confirmedExternal(session, check, target);
			if (!remove) { throw new ValidationError("Emoji removal unavailable"); }
			check();
			this.checkSession(session);
			try {
				await remove(target.id);
			} catch (err) {
				this.refuse(err, "Could not confirm emoji removal. Refresh before trying again.");
			}
		});
	}

	async thumbnails(target: IconTarget, selection: IconRef[], revision: string, size?: 64) {
		selection.forEach(validateSelection);
		const result = await this.images.thumbnails(this.resolve(target), selection, revision, size);
		if (revision !== this.images.revision(this.resolve(target))) {
			throw new ValidationError("Export changed");
		}
		return result;
	}

	private checkSession(session?: EmojiSession) {
		if (session !== this.context.session()) { throw new Error("Bot changed during check"); }
	}

	private async saveLinks(data: Registry, originalCount: number) {
		const key = `links:${data.applicationId}:${data.serverId ?? "app"}`;
		try {
			await new IconRegistry(this.context.directory, data.applicationId, data.serverId).write(data);
			this.unread.forget(key);
		} catch (err) {
			// Keep verified links available, but never publish additions that were not saved.
			data.bindings.length = originalCount;
			this.unread.report(key, `[Chat Relay] Cannot save shared emoji links. Retrying. ${reasonOf(err)}`);
		}
	}

	private async readCatalogs(targets: IconTarget[]) {
		const catalogs = [];
		const seen = new Set<number | undefined>();
		for (const target of targets) {
			const pack = this.resolve(target);
			if (seen.has(pack?.id)) { continue; }
			seen.add(pack?.id);
			const catalog = await this.images.catalog(pack);
			catalogs.push({target, pack, catalog});
		}
		return {catalogs, seen};
	}

	/** Only background reconciliation persists new links. Dashboard and CLI reports stay read-only. */
	scan(targets: IconTarget[], serverId?: string, mode: "inspect" | "reconcile" = "inspect") {
		const session = this.context.session();
		return this.serial.run(async () => {
			const check = () => this.checkSession(session);
			check();
			const inventory = await readInventory(this.context.directory, session, serverId, check, this.unread);
			const {data, remote} = inventory;
			const verified = data && remote ? compare([], data, remote).verified : undefined;
			const originalCount = data?.bindings.length ?? 0;
			const {catalogs, seen} = await this.readCatalogs(targets);
			const revisions: Revisions = new Map();
			check();
			for (const {target, pack, catalog} of catalogs) {
				const current = this.resolve(target);
				const revision = this.images.revision(current);
				if (pack?.id !== current?.id || (catalog && catalog.revision !== revision)) {
					throw new ValidationError("Export changed during check");
				}
				if (mode === "reconcile" && current && !current.isDeleted && catalog && data && verified) {
					linkMatching(data, current.id, catalog, verified);
				}
			}
			if (data && data.bindings.length !== originalCount) {
				await this.saveLinks(data, originalCount);
				check();
			}
			const reports = catalogs.map(({target, pack, catalog}) => {
				if (catalog && catalog.revision !== this.images.revision(this.resolve(target))) {
					throw new ValidationError("Export changed during check");
				}
				// The management list omits placeholders. Chat still verifies every existing binding.
				this.approve(pack, inventory.data, catalog, revisions);
				const instanceId = typeof target === "number" ? target : undefined;
				return inspectIcons(instanceId, pack, catalog, inventory);
			});
			if (session && data && verified) {
				await this.publish(session, data, verified, revisions, seen);
			} else {
				this.verified.delete(serverId);
			}
			return reports;
		});
	}

	private check(operator: string, session: EmojiSession, target: IconTarget, revision: string, serverId?: string) {
		if (!this.context.mayManage(operator, target, serverId)) { throw new Error("Icon management denied"); }
		if (this.context.session() !== session || this.images.revision(this.resolve(target)) !== revision) {
			throw new Error("Bot or export changed");
		}
	}

	private async snapshot(operator: string, session: EmojiSession, target: IconTarget, selection: IconRef[],
		serverId?: string, signal?: AbortSignal) {
		const pack = this.resolve(target);
		const revision = await this.images.prepare(pack);
		if (!pack || !revision) { throw new Error("Missing icon export"); }
		const check = () => this.check(operator, session, target, revision, serverId);
		check();
		const registry = new IconRegistry(this.context.directory, session.applicationId, serverId);
		const [data, inventory, tiles] = await Promise.all([
			registry.read(), retryEmojiLimit(() => fetchInventory(session, serverId), check, signal),
			this.images.selection(pack, selection, revision),
		]).catch(error => {
			this.verified.delete(serverId);
			throw error;
		});
		check();
		const diff = compare(tiles, data, inventory.remote, inventory.remaining);
		await this.publish(session, data, diff.verified);
		if (inventory.server && !inventory.server.canCreate) {
			throw new Error("Missing Create Expressions permission");
		}
		const fingerprint = createHash("sha256").update(JSON.stringify([
			revision, data, inventoryKey(inventory), tiles.map(tile => tile.digest),
		])).digest("hex");
		return {...diff, data, registry, tiles, fingerprint, check, revision, packId: pack.id, inventory};
	}

	/** A plan is kept only in memory. The caller never supplies bytes, credentials or remote IDs. */
	plan(operator: string, source: IconTarget, refs: IconRef[], serverId?: string) {
		if (!refs.length || refs.length > CAPACITY) { throw new Error("Invalid icon selection size"); }
		const target = typeof source === "number" ? source : {packId: source.packId};
		const unique = new Map<string, IconRef>();
		for (const ref of refs) {
			validateSelection(ref);
			unique.set(bindingKey(typeof target === "number" ? target : target.packId, ref), {...ref});
		}
		const selection = [...unique.values()];
		const session = this.context.session();
		return this.serial.run(async () => {
			if (!session) { throw new Error("Disconnected bot"); }
			if (session !== this.context.session()) { throw new Error("Bot changed before review"); }
			const snap = await this.snapshot(operator, session, target, selection, serverId);
			const serverName = snap.inventory.server?.name;
			const id = randomUUID();
			const expires = Date.now() + REVIEW_MS;
			for (const [owner, review] of this.reviews) {
				if (review.expires <= Date.now()) { this.reviews.delete(owner); }
			}
			const {generation} = session;
			this.reviews.set(operator, {
				id, generation, target, packId: snap.packId, selection, expires, serverId, serverName,
				fingerprint: snap.fingerprint, total: snap.creates.size,
			});
			return {
				id, expires, applicationId: session.applicationId, packId: snap.packId, revision: snap.revision,
				serverId, serverName,
				rows: snap.rows, creates: snap.creates.size, remaining: snap.remaining,
			};
		});
	}

	pending(operator: string, reviewId: string) {
		const review = this.reviews.get(operator);
		if (!review || review.id !== reviewId) { throw new Error("Unknown icon review"); }
		const {target, packId, total, serverId, serverName} = review;
		return {packId, total, serverId, serverName, ...(typeof target === "number" ? {instanceId: target} : {})};
	}

	apply(operator: string, reviewId: string, signal?: AbortSignal, onCreated?: () => void) {
		return this.serial.run(async () => {
			const review = this.reviews.get(operator);
			if (!review || review.id !== reviewId) { throw new Error("Unknown icon review"); }
			this.reviews.delete(operator);
			signal?.throwIfAborted();
			if (review.expires <= Date.now()) { throw new Error("Expired icon review"); }
			const {target, selection, serverId} = review;
			const session = this.context.session();
			if (session?.generation !== review.generation) { throw new Error("Bot changed"); }
			const snap = await this.snapshot(operator, session, target, selection, serverId, signal);
			if (review.packId !== snap.packId || review.fingerprint !== snap.fingerprint
				|| review.expires <= Date.now()) {
				throw new Error("Stale icon review");
			}
			if (snap.creates.size > snap.remaining) { throw new Error("Insufficient emoji capacity"); }
			if (serverId && snap.rows.some(row => row.action === "conflict" || row.action === "unavailable")) {
				throw new Error("Blocked server emoji selection");
			}
			const check = () => {
				signal?.throwIfAborted();
				snap.check();
			};
			const {registry, data, packId} = snap;
			for (const [digest, {image, name}] of snap.creates) {
				if (!image) { throw new Error("Missing image"); }
				check();
				let entry = data.icons.find(icon => icon.digest === digest);
				if (!entry) {
					entry = {digest, emojiId: null};
					data.icons.push(entry);
				}
				entry.emojiId = null;
				entry.name = name;
				delete entry.migrated;
				await registry.write(data);
				const emoji = await create(session, snap.inventory, name, uploadPng(image), check, signal)
					.catch(error => {
						if (serverId) { this.verified.delete(serverId); }
						throw error;
					});
				recordCreated(emoji, name, snap.inventory);
				entry.emojiId = emoji.id;
				await registry.write(data);
				snap.verified.set(digest, emoji);
				onCreated?.();
			}
			check();
			const bindings = new Map(data.bindings.map(ref => [bindingKey(ref.packId, ref), ref]));
			const revisions = new Map<string, string>();
			for (const {ref, digest} of snap.tiles) {
				if (digest && snap.verified.has(digest)) {
					const key = bindingKey(packId, ref);
					bindings.set(key, {packId, ...ref, digest, revision: snap.revision});
					revisions.set(key, snap.revision);
				}
			}
			const updated = [...bindings.values()];
			if (JSON.stringify(data.bindings) !== JSON.stringify(updated)) {
				data.bindings = updated;
				await registry.write(data);
			}
			check();
			await this.publish(session, data, snap.verified, revisions);
			return {created: snap.creates.size, rows: snap.rows};
		});
	}
}

async function create(session: EmojiSession, expected: RemoteInventory, name: string, png: Buffer,
	check: () => void, signal?: AbortSignal) {
	return retryEmojiLimit(async () => {
		const server = expected.server;
		if (server) {
			// Recheck every attempt, including after a wait. Only our own confirmed creates may have changed.
			const live = await fetchInventory(session, server.id);
			if (!live.server?.canCreate || !live.remaining || inventoryKey(live) !== inventoryKey(expected)) {
				throw new Error("Server inventory changed");
			}
			check();
			return session.server!.create(server.id, name, png);
		}
		return session.create(name, png);
	}, check, signal);
}
