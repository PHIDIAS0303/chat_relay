import {mkdtemp, readFile, readdir, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PNG} from "pngjs";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {EmojiRateLimit, type ApplicationEmoji, type EmojiSession} from "../../discord/index.js";
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import type {IconPack} from "../../lib/iconPack.js";
import {IconRegistry, type IconRef} from "../../lib/iconRegistry.js";
import {IconSync} from "../../lib/iconSync.js";

const plate: IconRef = {category: "item", id: "iron-plate"};
const unit: IconRef = {category: "item", id: "processing-unit"};
const tier: IconRef = {category: "quality", id: "legendary"};
const pilot = [plate, unit, tier];
const app = "123456789012345678";
const admin = "operator";
const assets = {metadata: `metadata.${"a".repeat(40)}.json`, spritesheet: `spritesheet.${"b".repeat(40)}.png`};
const pack: IconPack = {id: 77, isDeleted: false, updatedAtMs: 1, exportManifest: {assets}};
let directory: string;

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "chat-relay-icons-"));
	const sheet = new PNG({width: 96, height: 32, fill: true});
	for (const [i, color] of [0x999999ff, 0x3355ffff, 0xffaa00ff].entries()) {
		sheet.data.writeUInt32BE(color, 32 * i * 4);
	}
	const tile = (name: string, x: number) => ({name, icon: {x, y: 0, size: 32}});
	await writeFile(join(directory, assets.metadata), JSON.stringify({
		item: [tile(plate.id, 0), tile(unit.id, 32), tile("copy", 0)],
		quality: [tile(tier.id, 64), tile("copy", 0)],
	}));
	await writeFile(join(directory, assets.spritesheet), PNG.sync.write(sheet));
});

afterEach(async () => {
	vi.restoreAllMocks();
	await rm(directory, {recursive: true, force: true});
});

function setup() {
	const inventory: ApplicationEmoji[] = [];
	const create = vi.fn(async (name: string, png: Buffer) => {
		const image = PNG.sync.read(png);
		expect([image.width, image.height]).toEqual([128, 128]);
		expect(name).toMatch(/^cr_[a-f0-9]{24}$/);
		const entry = {name, id: `99999999999999999${inventory.length}`};
		inventory.push(entry);
		return entry;
	});
	const list = vi.fn(async () => inventory.map(entry => ({...entry})));
	const state = {
		session: {applicationId: app, generation: Symbol("bot"), list, create} as EmojiSession,
		pack: {...pack}, allowed: true,
	};
	const restart = () => new IconSync({
		directory,
		session: () => state.session,
		pack: id => (id === 1 ? state.pack : {...pack, id: 88}),
		mayManage: operator => state.allowed && operator === admin,
	}, exportedIconLookup(directory));
	const engine = restart();
	const registry = new IconRegistry(directory, app);
	return {inventory, create, list, state, restart, engine, registry};
}

describe("Application emoji registry and synchronization", () => {
	it("previews without writes, commits exactly the selection, then survives a restart and no-op replay", async () => {
		const {engine, create, restart, registry, list} = setup();
		const selection = [...pilot, plate];
		const plan = await engine.plan(admin, 1, selection);
		expect(plan).toMatchObject({applicationId: app, packId: 77, creates: 3, remaining: 2000});
		expect(plan.rows.map(row => row.action)).toEqual(["create", "create", "create"]);
		expect(create).not.toHaveBeenCalled();
		expect(await readdir(directory)).toHaveLength(2);
		selection[0] = {category: "item", id: "other"};
		await expect(engine.apply(admin, plan.id)).resolves.toMatchObject({created: 3});
		expect(create).toHaveBeenCalledTimes(3);
		const saved = await registry.read();
		expect(saved.bindings).toHaveLength(3);
		expect(JSON.stringify(saved)).not.toMatch(/base64|iVBOR|token|operator/);
		const next = restart();
		expect(next.lookup(1, plate)).toBeUndefined();
		await next.refresh();
		const reads = list.mock.calls.length;
		expect(next.lookup(1, plate)?.id).toBe(saved.icons[0].emojiId);
		expect(next.lookup(1, tier)?.id).toBe(saved.icons[2].emojiId);
		expect(list).toHaveBeenCalledTimes(reads);
		const again = await next.plan(admin, 1, pilot);
		expect(again.creates).toBe(0);
		const write = vi.spyOn(IconRegistry.prototype, "write");
		expect((await next.apply(admin, again.id)).created).toBe(0);
		expect(write).not.toHaveBeenCalled();
		expect(create).toHaveBeenCalledTimes(3);
	});

	it("shares pixels across prototypes and packs, keeps both mappings and ignores unavailable tiles", async () => {
		const {engine, create, state} = setup();
		const alias: IconRef = {category: "quality", id: "copy"};
		const plan = await engine.plan(admin, 1, [plate, alias, {category: "item", id: "no-icon"}]);
		expect(plan.rows.map(row => row.action)).toEqual(["create", "reuse", "unavailable"]);
		await engine.apply(admin, plan.id);
		const second = await engine.plan(admin, 2, [plate]);
		expect(second.creates).toBe(0);
		await engine.apply(admin, second.id);
		expect(create).toHaveBeenCalledOnce();
		expect(engine.lookup(1, alias)?.id).toBeTruthy();
		expect(engine.lookup(1, alias)).toEqual(engine.lookup(2, plate));
		state.pack.isDeleted = true;
		expect(engine.lookup(1, alias)).toBeUndefined();
		expect(engine.lookup(2, plate)).toBeDefined();
	});

	it("persists intent before a lost response and never adopts a remote emoji by name", async () => {
		const {engine, create, inventory, restart, registry} = setup();
		create.mockImplementationOnce(async name => {
			expect((await registry.read()).icons[0].emojiId).toBeNull();
			inventory.push({name, id: "111111111111111111"});
			throw new Error("Timeout");
		});
		const plan = await engine.plan(admin, 1, [plate]);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Timeout");
		const next = restart();
		const review = await next.plan(admin, 1, [plate]);
		expect(review.rows[0].action).toBe("conflict");
		await next.apply(admin, review.id);
		expect(create).toHaveBeenCalledOnce();
		expect(next.lookup(1, plate)).toBeUndefined();
	});

	it("only retries an unconfirmed missing create after a fresh review", async () => {
		const {engine, create, restart} = setup();
		create.mockRejectedValueOnce(new Error("Unavailable"));
		const plan = await engine.plan(admin, 1, [plate]);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Unavailable");
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Unknown");
		const next = restart();
		const retry = await next.plan(admin, 1, [plate]);
		expect(retry.rows[0].action).toBe("retry");
		expect(create).toHaveBeenCalledOnce();
		await next.apply(admin, retry.id);
		expect(next.lookup(1, plate)).toBeDefined();
	});

	it("stops between uploads and reuses confirmed results on resume", async () => {
		const {engine, create, restart, registry} = setup();
		const stop = new AbortController();
		const first = create.getMockImplementation()!;
		create.mockImplementationOnce(async (name, png) => {
			const result = await first(name, png);
			stop.abort();
			return result;
		});
		const plan = await engine.plan(admin, 1, pilot);
		await expect(engine.apply(admin, plan.id, stop.signal)).rejects.toThrow();
		expect((await registry.read()).icons[0].emojiId).toBeTruthy();
		const next = restart();
		const review = await next.plan(admin, 1, pilot);
		expect(review.creates).toBe(2);
		await next.apply(admin, review.id);
		expect(create).toHaveBeenCalledTimes(3);
	});

	it.each(["permission", "rotation", "export", "inventory", "expiry"])("rejects changes to %s", async change => {
		const {engine, inventory, state, create} = setup();
		const plan = await engine.plan(admin, 1, pilot);
		if (change === "permission") { state.allowed = false; }
		if (change === "rotation") { state.session = {...state.session, generation: Symbol("new")}; }
		if (change === "export") { state.pack.id += 1; }
		if (change === "inventory") { inventory.push({id: app, name: "manual"}); }
		if (change === "expiry") { vi.spyOn(Date, "now").mockReturnValue(plan.expires); }
		await expect(engine.apply(admin, plan.id)).rejects.toThrow();
		expect(create).not.toHaveBeenCalled();
	});

	it("isolates applications and fails closed when inventory disappears", async () => {
		const {engine, state, list} = setup();
		const plan = await engine.plan(admin, 1, [plate]);
		await engine.apply(admin, plan.id);
		list.mockRejectedValueOnce(new Error("offline"));
		await expect(engine.refresh()).rejects.toThrow("offline");
		expect(engine.lookup(1, plate)).toBeUndefined();
		await engine.refresh();
		expect(engine.lookup(1, plate)).toBeDefined();
		state.session = {...state.session, applicationId: "111111111111111111", generation: Symbol("other app")};
		expect(engine.lookup(1, plate)).toBeUndefined();
		await engine.refresh();
		expect(engine.lookup(1, plate)).toBeUndefined();
	});

	it("checks authorization before inventory access and consumes a review only once", async () => {
		const {engine, list, create} = setup();
		await expect(engine.plan("other", 1, pilot)).rejects.toThrow("denied");
		expect(list).not.toHaveBeenCalled();
		const plan = await engine.plan(admin, 1, [plate]);
		await expect(engine.apply("other", plan.id)).rejects.toThrow("Unknown");
		const runs = await Promise.allSettled([engine.apply(admin, plan.id), engine.apply(admin, plan.id)]);
		expect(runs.map(run => run.status)).toEqual(["fulfilled", "rejected"]);
		expect(create).toHaveBeenCalledOnce();
	});

	it("detects insufficient capacity before the first write", async () => {
		const {engine, inventory, create} = setup();
		for (let i = 0; i < 1999; i++) { inventory.push({id: String(100000000000000000n + BigInt(i)), name: `x${i}`}); }
		const plan = await engine.plan(admin, 1, pilot);
		expect(plan.remaining).toBe(1);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("capacity");
		expect(create).not.toHaveBeenCalled();
	});

	it("bounds retries to explicit rate limits", async () => {
		const {engine, create} = setup();
		create.mockRejectedValue(new EmojiRateLimit(1));
		const plan = await engine.plan(admin, 1, [unit]);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("rate limit");
		expect(create).toHaveBeenCalledTimes(3);
	});

	it("rechecks permissions before a rate-limited retry", async () => {
		const {engine, create, state} = setup();
		create.mockImplementationOnce(async () => {
			state.allowed = false;
			throw new EmojiRateLimit(1);
		});
		const plan = await engine.plan(admin, 1, [unit]);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("denied");
		expect(create).toHaveBeenCalledOnce();
	});

	it("drops stale bindings and never overwrites renamed emojis", async () => {
		const {engine, inventory, create} = setup();
		const plan = await engine.plan(admin, 1, [plate]);
		await engine.apply(admin, plan.id);
		expect(engine.lookup(1, plate)).toBeDefined();
		vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600_000);
		expect(engine.lookup(1, plate)).toBeUndefined();
		inventory[0].name = "manually_renamed";
		const review = await engine.plan(admin, 1, [plate]);
		expect(review.rows[0].action).toBe("conflict");
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(create).toHaveBeenCalledOnce();
	});

	it("does not start a create when recording its intent fails", async () => {
		const {engine, create} = setup();
		const plan = await engine.plan(admin, 1, [tier]);
		vi.spyOn(IconRegistry.prototype, "write").mockRejectedValueOnce(new Error("disk full"));
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("disk full");
		expect(create).not.toHaveBeenCalled();
	});

	it("rejects corrupt state without overwriting it", async () => {
		const {engine, create} = setup();
		const path = join(directory, `chat-relay-icons-${app}.json`);
		await writeFile(path, "damaged");
		await expect(engine.plan(admin, 1, pilot)).rejects.toThrow("registry");
		expect(await readFile(path, "utf8")).toBe("damaged");
		expect(create).not.toHaveBeenCalled();
	});
});
