import {createHash, randomUUID} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
import {EmojiRateLimit, type ApplicationEmoji, type EmojiSession} from "../discord/index.js";
import {exportedIconLookup} from "./exportedIcons.js";
import type {IconPack} from "./iconPack.js";
import {bindingKey, IconRegistry, validateRef, type IconRef, type Registry} from "./iconRegistry.js";
import {emojiName, exportKey, readTile, uploadPng} from "./iconTiles.js";
import {Serial} from "./serial.js";

const CAPACITY = 2000;
const REVIEW_MS = 5 * 60_000;
const INVENTORY_MS = 5 * 60_000;

interface IconContext {
	directory: string;
	session(): EmojiSession | undefined;
	pack(instanceId: number): IconPack | undefined;
	mayManage(operator: string): boolean;
}

interface Review {
	id: string;
	generation: symbol;
	instanceId: number;
	selection: IconRef[];
	expires: number;
	fingerprint: string;
}

type Tile = ReturnType<typeof readTile>;
type Action = "create" | "retry" | "reuse" | "conflict" | "unavailable";
type Row = IconRef & {action: Action};

function compare(tiles: Tile[], data: Registry, inventory: ApplicationEmoji[]) {
	const byId = new Map(inventory.map(entry => [entry.id, entry]));
	const names = new Set(inventory.map(entry => entry.name));
	const recorded = new Map(data.icons.map(icon => [icon.digest, icon.emojiId]));
	const creates = new Map<string, NonNullable<Tile["image"]>>();
	const verified = new Map<string, ApplicationEmoji>();
	for (const {digest, emojiId} of data.icons) {
		const remote = emojiId && byId.get(emojiId);
		if (remote && remote.name === emojiName(digest)) { verified.set(digest, remote); }
	}
	const rows: Row[] = [];
	for (const {ref, image, digest} of tiles) {
		let action: Action = "unavailable";
		if (digest && image) {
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
				creates.set(digest, image);
			}
		}
		rows.push({...ref, action});
	}
	const remaining = CAPACITY - inventory.length;
	return {rows, creates, verified, remaining};
}

/** One writer per controller, shared by all future CLI and dashboard requests. */
export class IconSync {
	private readonly serial = new Serial();
	private readonly reviews = new Map<string, Review>();
	private readonly verified = new Map<string, {emoji: ApplicationEmoji; revision: string}>();
	private generation?: symbol;
	private verifiedUntil = 0;

	constructor(
		private readonly context: IconContext,
		private readonly images = exportedIconLookup(),
	) {}

	/** Synchronous, fail-closed lookup. No inventory or disk reads in the message path. */
	lookup(instanceId: number, ref: IconRef) {
		const pack = this.context.pack(instanceId);
		if (!pack || this.generation !== this.context.session()?.generation
			|| Date.now() >= this.verifiedUntil) { return undefined; }
		const found = this.verified.get(bindingKey(pack.id, ref));
		return found && found.revision === exportKey(pack) ? {...found.emoji} : undefined;
	}

	private publish(session: EmojiSession, data: Registry, verified: Map<string, ApplicationEmoji>) {
		this.generation = session.generation;
		this.verifiedUntil = Date.now() + INVENTORY_MS;
		this.verified.clear();
		for (const ref of data.bindings) {
			const emoji = verified.get(ref.digest);
			if (emoji) { this.verified.set(bindingKey(ref.packId, ref), {emoji, revision: ref.revision}); }
		}
	}

	/** Rebuild the verified cache after a restart. No review, upload or registry mutation. */
	refresh() {
		return this.serial.run(async () => {
			this.verified.clear();
			const session = this.context.session();
			if (!session) { return; }
			const data = await new IconRegistry(this.context.directory, session.applicationId).read();
			const {verified} = compare([], data, await session.list());
			if (session === this.context.session()) { this.publish(session, data, verified); }
		});
	}

	private check(operator: string, session: EmojiSession, instanceId: number, revision: string) {
		if (!this.context.mayManage(operator)) { throw new Error("Icon management denied"); }
		if (this.context.session() !== session || exportKey(this.context.pack(instanceId)) !== revision) {
			throw new Error("Bot or export changed");
		}
	}

	private async snapshot(operator: string, session: EmojiSession, instanceId: number, selection: IconRef[]) {
		const pack = this.context.pack(instanceId);
		const revision = exportKey(pack);
		if (!pack || !revision) { throw new Error("Missing icon export"); }
		const check = () => this.check(operator, session, instanceId, revision);
		check();
		const registry = new IconRegistry(this.context.directory, session.applicationId);
		const [data, inventory, assets] = await Promise.all([
			registry.read(), session.list(), this.images.itemAssets(pack),
		]);
		check();
		const tiles = selection.map(ref => readTile(ref, assets.icon(ref.category, ref.id)));
		const diff = compare(tiles, data, inventory);
		const remote = inventory.map(({id, name}) => [id, name]).sort();
		const fingerprint = createHash("sha256").update(JSON.stringify([
			revision, data, remote, tiles.map(tile => tile.digest),
		])).digest("hex");
		this.publish(session, data, diff.verified);
		return {...diff, data, registry, tiles, fingerprint, check, revision, packId: pack.id};
	}

	/** A plan is kept only in memory. The caller never supplies bytes, credentials or remote IDs. */
	plan(operator: string, instanceId: number, refs: IconRef[]) {
		if (!refs.length || refs.length > CAPACITY) { throw new Error("Invalid icon selection size"); }
		const unique = new Map<string, IconRef>();
		for (const ref of refs) {
			validateRef(ref);
			unique.set(bindingKey(instanceId, ref), {...ref});
		}
		const selection = [...unique.values()];
		return this.serial.run(async () => {
			const session = this.context.session();
			if (!session) { throw new Error("Disconnected bot"); }
			const snap = await this.snapshot(operator, session, instanceId, selection);
			const id = randomUUID();
			const expires = Date.now() + REVIEW_MS;
			for (const [owner, review] of this.reviews) {
				if (review.expires <= Date.now()) { this.reviews.delete(owner); }
			}
			const {generation} = session;
			this.reviews.set(operator, {id, generation, instanceId, selection, expires, fingerprint: snap.fingerprint});
			return {
				id, expires, applicationId: session.applicationId, packId: snap.packId,
				rows: snap.rows, creates: snap.creates.size, remaining: snap.remaining,
			};
		});
	}

	apply(operator: string, reviewId: string, signal?: AbortSignal) {
		return this.serial.run(async () => {
			const review = this.reviews.get(operator);
			if (!review || review.id !== reviewId) { throw new Error("Unknown icon review"); }
			this.reviews.delete(operator);
			if (review.expires <= Date.now()) { throw new Error("Expired icon review"); }
			const {instanceId, selection} = review;
			const session = this.context.session();
			if (session?.generation !== review.generation) { throw new Error("Bot changed"); }
			const snap = await this.snapshot(operator, session, instanceId, selection);
			if (review.fingerprint !== snap.fingerprint || review.expires <= Date.now()) {
				throw new Error("Stale icon review");
			}
			if (snap.creates.size > snap.remaining) { throw new Error("Insufficient application emoji capacity"); }
			const check = () => {
				signal?.throwIfAborted();
				snap.check();
			};
			const {registry, data, packId} = snap;
			for (const [digest, image] of snap.creates) {
				check();
				let entry = data.icons.find(icon => icon.digest === digest);
				if (!entry) {
					entry = {digest, emojiId: null};
					data.icons.push(entry);
				}
				entry.emojiId = null;
				await registry.write(data);
				const name = emojiName(digest);
				const emoji = await create(session, name, uploadPng(image), check, signal);
				if (emoji.name !== name) { throw new Error("Unexpected created emoji name"); }
				entry.emojiId = emoji.id;
				await registry.write(data);
				snap.verified.set(digest, emoji);
			}
			check();
			const bindings = new Map(data.bindings.map(ref => [bindingKey(ref.packId, ref), ref]));
			for (const {ref, digest} of snap.tiles) {
				if (digest && snap.verified.has(digest)) {
					bindings.set(bindingKey(packId, ref), {packId, ...ref, digest, revision: snap.revision});
				}
			}
			const updated = [...bindings.values()];
			if (JSON.stringify(data.bindings) !== JSON.stringify(updated)) {
				data.bindings = updated;
				await registry.write(data);
			}
			check();
			this.publish(session, data, snap.verified);
			return {created: snap.creates.size, rows: snap.rows};
		});
	}
}

async function create(session: EmojiSession, name: string, png: Buffer, check: () => void, signal?: AbortSignal) {
	for (let attempt = 0; ; attempt++) {
		check();
		try {
			return await session.create(name, png);
		} catch (err) {
			if (!(err instanceof EmojiRateLimit) || attempt >= 2
				|| !(err.retryAfterMs >= 0 && err.retryAfterMs <= 30_000)) {
				throw err;
			}
			await wait(err.retryAfterMs, undefined, {signal});
		}
	}
}
