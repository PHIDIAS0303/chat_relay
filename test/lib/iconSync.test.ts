import {mkdtemp, readFile, readdir, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PNG} from "pngjs";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {EmojiRateLimit, type ApplicationEmoji, type EmojiSession} from "../../discord/index.js";
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import {availableIconPacks, type IconPack} from "../../lib/iconPack.js";
import {IconRegistry, type IconRef} from "../../lib/iconRegistry.js";
import {IconSync} from "../../lib/iconSync.js";
import {IconJobs} from "../../lib/iconJobs.js";
import {formatDoctor, IconDoctorRequest, IconReportSchema} from "../../lib/iconReport.js";
import {watchIcons} from "../../lib/iconWatcher.js";
import {Check as matches} from "@sinclair/typebox/value";
import {Address, CommandTree, Command, MessageRequest, type IUser} from "@clusterio/lib";
import {
	IconJobRequest, IconPacksRequest, IconThumbnailsRequest, PackIconDoctorRequest, PlanIconSyncRequest, plugin,
} from "../../index.js";
import register from "../../ctl.js";

const plate: IconRef = {category: "item", id: "iron-plate"};
const unit: IconRef = {category: "item", id: "processing-unit"};
const planet: IconRef = {category: "space-location", id: "nauvis"};
const pilot = [plate, unit, planet];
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
		"space-location": [tile(planet.id, 64), tile("copy", 0)],
		quality: [tile("legendary", 64), tile("normal", 0)],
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
	const instancePack = vi.fn((id: number) => (id === 1 ? state.pack : {...pack, id: 88}));
	const packs = new Map([[77, state.pack], [88, {...pack, id: 88}]]);
	const restart = () => new IconSync({
		directory,
		session: () => state.session,
		pack: instancePack,
		packById: id => packs.get(id),
		mayManage: operator => state.allowed && operator === admin,
	}, exportedIconLookup(directory));
	const engine = restart();
	const registry = new IconRegistry(directory, app);
	return {inventory, create, list, state, restart, engine, registry, instancePack, packs};
}

describe("Application emoji registry and synchronization", () => {
	it("pins an instance report and review to its pack even when another has identical art", async () => {
		const {engine, state, create} = setup();
		const report = await engine.doctor(1);
		expect(report).toMatchObject({instanceId: 1, packId: 77});
		expect(formatDoctor(report)).toContain("Instance 1");
		const plan = await engine.plan(admin, 1, [plate]);
		state.pack = {...state.pack, id: 88};
		expect((await engine.doctor(1)).packId).toBe(88);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Stale icon review");
		expect(create).not.toHaveBeenCalled();
	});

	it("rejects reassignment to identical artwork while rechecking inventory for an upload", async () => {
		const {engine, list, state, create, registry} = setup();
		const plan = await engine.plan(admin, 1, [plate]);
		list.mockImplementationOnce(async () => {
			state.pack = {...state.pack, id: 88};
			return [];
		});
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Bot or export changed");
		expect(create).not.toHaveBeenCalled();
		expect((await registry.read()).bindings).toEqual([]);
	});

	it("lists exported packs in preview order without needing an instance", () => {
		const latest = {...pack, id: 88, name: "Latest", updatedAtMs: 2};
		const sameAge = {...latest, id: 87, name: "Same age"};
		const deleted = {...latest, id: 99, isDeleted: true};
		const incomplete = {...latest, id: 100, exportManifest: undefined};
		const packs = [sameAge, deleted, pack, latest, incomplete];
		const images = exportedIconLookup(directory);
		const available = (id: number) => availableIconPacks(id, packs, images.hasExport);
		expect(available(pack.id)).toEqual([pack, latest, sameAge]);
		expect(available(deleted.id)).toEqual([latest, sameAge, pack]);
		expect(availableIconPacks(null, [], () => true)).toEqual([]);
	});

	it("requires pack list access for pack reads and review, without requiring instance access", () => {
		const checkPermission = vi.fn();
		const user = {checkPermission} as unknown as IUser;
		const scope = {packId: 77};
		const message = new MessageRequest(1, new Address(Address.control, 1),
			new Address(Address.controller, 0), "test", scope);
		const permissions = [["core.controller.get_config"], ["core.mod_pack.list"], ["chat_relay.channel.check"]];
		for (const request of [IconPacksRequest, PackIconDoctorRequest, IconThumbnailsRequest]) {
			expect(plugin.messages).toContain(request);
			request.permission(user, message);
			expect(checkPermission.mock.calls).toEqual(permissions);
			checkPermission.mockClear();
		}
		PlanIconSyncRequest.permission(user, message);
		expect(checkPermission.mock.calls).toEqual([
			["core.controller.update_config"], ["chat_relay.icons.manage"], ["core.mod_pack.list"],
		]);
		checkPermission.mockClear();
		PlanIconSyncRequest.permission(user, new MessageRequest(2, message.src, message.dst, "test", {instanceId: 1}));
		expect(checkPermission.mock.calls).toEqual([["core.controller.update_config"], ["chat_relay.icons.manage"]]);
	});

	it("only accepts one source on the wire", () => {
		const source = {packId: 77};
		const report = new PackIconDoctorRequest(77);
		expect(PackIconDoctorRequest.fromJSON(source)).toEqual(report);
		expect(matches(PackIconDoctorRequest.jsonSchema, {...source, instanceId: 1})).toBe(false);
		const review = new PlanIconSyncRequest(source, [plate]);
		const query = new IconThumbnailsRequest(source, `graphics:${"a".repeat(64)}`, [plate]);
		for (const [message, request] of [[PlanIconSyncRequest, review], [IconThumbnailsRequest, query]] as const) {
			expect(matches(message.jsonSchema, request)).toBe(true);
			expect(message.fromJSON(JSON.parse(JSON.stringify(request)))).toEqual(request);
			expect(matches(message.jsonSchema, {...request, instanceId: 1})).toBe(false);
			expect(matches(message.jsonSchema, {...request, packId: undefined})).toBe(false);
			expect(matches(message.jsonSchema, {...request, directory: "other"})).toBe(false);
		}
	});

	it("tracks a sync by pack through completion and binds only that pack without any instance lookup", async () => {
		const {engine, instancePack, create, registry} = setup();
		instancePack.mockImplementation(() => { throw new Error("No instances"); });
		const source = {packId: 77};
		const report = await engine.doctor(source);
		expect(report).toMatchObject({packId: 77, usable: 5});
		expect(report).not.toHaveProperty("instanceId");
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
		const plan = await engine.plan(admin, source, [plate]);
		expect(plan).toMatchObject({packId: 77, revision: report.revision, creates: 1});
		expect(create).not.toHaveBeenCalled();
		const jobs = new IconJobs(engine, vi.fn());
		const job = jobs.start(admin, plan.id);
		expect(job).toMatchObject({packId: 77, state: "running"});
		expect(job).not.toHaveProperty("instanceId");
		expect(matches(IconJobRequest.Response.jsonSchema, {job})).toBe(true);
		await vi.waitFor(() => expect(jobs.status(admin)).toMatchObject({packId: 77, state: "complete", created: 1}));
		expect((await registry.read()).bindings).toEqual([expect.objectContaining({packId: 77})]);
		expect((await engine.doctor(source)).counts?.unchanged).toBe(1);
		expect((await engine.doctor({packId: 88})).counts?.unchanged).toBe(0);
		expect(instancePack).not.toHaveBeenCalled();
	});

	it("does not substitute another export for a missing, deleted or revoked pack", async () => {
		const {engine, create, instancePack, packs, state} = setup();
		const target = {packId: 77};
		await expect(engine.plan("other", target, [plate])).rejects.toThrow("denied");
		const review = await engine.plan(admin, target, [plate]);
		state.pack.isDeleted = true;
		await expect(engine.apply(admin, review.id)).rejects.toThrow("Missing icon export");
		packs.delete(77);
		await expect(engine.plan(admin, target, [plate])).rejects.toThrow("Missing icon export");
		expect((await engine.doctor(target)).steps.join(" ")).not.toMatch(/instance/i);
		expect(instancePack).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
	});

	it("reviews only selected composites, then rechecks both source tiles after restart", async () => {
		const {engine, create, restart, registry, state} = setup();
		const variant = {...unit, quality: "legendary"};
		const before = await engine.doctor(1);
		expect(before.qualities.map(q => q.id)).toEqual(["legendary"]);
		expect(before.rows.every(row => !row.quality && row.category !== "quality")).toBe(true);
		const plan = await engine.plan(admin, 1, [unit, variant, variant]);
		expect(plan.creates).toBe(2);
		expect(create).not.toHaveBeenCalled();
		await engine.apply(admin, plan.id);
		const png = PNG.sync.read(create.mock.calls[1][1]);
		expect(png.data.readUInt32BE(0)).toBe(0x3355ffff);
		expect(png.data.readUInt32BE(64 * 128 * 4)).toBe(0xffaa0040);
		const next = restart();
		const after = await next.doctor(1);
		expect(after.counts?.unchanged).toBe(2);
		expect(next.lookup(1, variant)).toBeDefined();
		expect(next.lookup(1, variant)).not.toEqual(next.lookup(1, unit));
		expect(next.lookup(1, {...plate, quality: "legendary"})).toBeUndefined();
		const old = await registry.read();
		old.bindings.push({...old.bindings[0], category: "quality", id: "legendary"});
		await registry.write(old);
		const metadata = `metadata.${"c".repeat(40)}.json`;
		const data = JSON.parse(await readFile(join(directory, assets.metadata), "utf8"));
		data.quality[0].icon.x = 0;
		await writeFile(join(directory, metadata), JSON.stringify(data));
		state.pack.exportManifest = {assets: {...assets, metadata}};
		expect((await next.doctor(1)).counts).toMatchObject({changed: 1, unchanged: 1, unused: 0});
		expect(next.lookup(1, variant)).toBeUndefined();
		expect(next.lookup(1, unit)).toBeDefined();
		expect(await registry.read()).toEqual(old);
		expect(create).toHaveBeenCalledTimes(2);
	});

	it("blocks standalone badges and refuses to upload a base tile for a missing quality", async () => {
		const {engine, create} = setup();
		expect(() => engine.plan(admin, 1, [{category: "quality", id: "legendary"}])).toThrow();
		expect(() => engine.plan(admin, 1, [{...planet, quality: "rare"}])).toThrow();
		expect(() => engine.plan(admin, 1, [{...unit, quality: "normal"}])).toThrow();
		const plan = await engine.plan(admin, 1, [{...unit, quality: "missing"}]);
		expect(plan.rows[0].action).toBe("unavailable");
		expect(create).not.toHaveBeenCalled();
	});

	it.each(["space-location", "planet"])("reuses duplicate %s images across categories", async key => {
		const {engine, restart, create} = setup();
		const metadata = JSON.parse(await readFile(join(directory, assets.metadata), "utf8"));
		const locations = metadata["space-location"];
		delete metadata["space-location"];
		metadata[key] = [...locations, {name: plate.id, icon: {x: 32, y: 0, size: 32}}];
		await writeFile(join(directory, assets.metadata), JSON.stringify(metadata));
		const location: IconRef = {category: "space-location", id: plate.id};
		const plan = await engine.plan(admin, 1, [plate, unit, location, planet, planet]);
		expect(plan.rows.map(row => row.action)).toEqual(["create", "create", "reuse", "create"]);
		expect(create).not.toHaveBeenCalled();
		await engine.apply(admin, plan.id);
		const next = restart();
		const report = await next.doctor(1);
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
		expect(report.counts?.unchanged).toBe(4);
		expect(next.lookup(1, location)).toEqual(next.lookup(1, unit));
		expect(next.lookup(1, location)).not.toEqual(next.lookup(1, plate));
		expect(next.lookup(1, planet)).toBeDefined();
		expect(next.lookup(2, location)).toBeUndefined();
		expect(create).toHaveBeenCalledTimes(3);
	});

	it("reviews a full pack by item, charges only distinct new images and preserves the pilot", async () => {
		const {engine, create, restart} = setup();
		const aliases = Array.from({length: 398}, (_, i) => ({
			name: `variant-${i}`, icon: {x: i % 2 ? 32 : 0, y: 0, size: 32},
		}));
		const metadata = JSON.parse(await readFile(join(directory, assets.metadata), "utf8"));
		metadata.item = [...metadata.item.slice(0, 2), ...aliases];
		await writeFile(join(directory, assets.metadata), JSON.stringify(metadata));
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		const before = await engine.doctor(1);
		const refs = before.rows.filter(r => r.category === "item" && r.state === "new")
			.map(({category, id}) => ({category, id}));
		const review = await engine.plan(admin, 1, refs);
		expect(review.rows).toHaveLength(399);
		expect(review.creates).toBe(1);
		expect(review.rows.filter(row => row.action === "reuse")).toHaveLength(398);
		expect(create).toHaveBeenCalledOnce();
		await engine.apply(admin, review.id);
		const next = restart();
		const after = await next.doctor(1);
		expect(after.counts).toMatchObject({unchanged: 400, new: 2});
		expect(next.lookup(1, plate)).toEqual(engine.lookup(1, plate));
		expect(next.lookup(1, planet)).toBeUndefined();
		expect((await next.plan(admin, 1, refs)).creates).toBe(0);
		expect(create).toHaveBeenCalledTimes(2);
	});

	it("isolates progress, stops between creates and reuses the completed upload after restart", async () => {
		const {engine, create, restart} = setup();
		const finished = vi.fn();
		const jobs = new IconJobs(engine, finished);
		const {id} = await engine.plan(admin, 1, [plate, unit]);
		const real = create.getMockImplementation()!;
		create.mockImplementationOnce(async (name, png) => {
			expect(jobs.status("other", id)).toBeUndefined();
			expect(jobs.status(admin, "another")).toMatchObject({state: "running"});
			expect(jobs.status(admin, id)).toMatchObject({state: "stopping"});
			return real(name, png);
		});
		const running = jobs.start(admin, id);
		expect(running).toMatchObject({state: "running", total: 2, created: 0});
		expect(jobs.start(admin, id)).toEqual(running);
		await vi.waitFor(() => expect(finished).toHaveBeenCalledOnce());
		expect(jobs.status(admin)).toMatchObject({state: "cancelled", created: 1});
		expect(create).toHaveBeenCalledOnce();
		const next = restart();
		const retry = await next.plan(admin, 1, [plate, unit]);
		expect(retry.creates).toBe(1);
		const resumed = new IconJobs(next, finished);
		resumed.start(admin, retry.id);
		await vi.waitFor(() => expect(resumed.status(admin)?.state).toBe("complete"));
		expect(create).toHaveBeenCalledTimes(2);
		const report = await next.doctor(1);
		expect(report.rows[0].emojiId).toBe(next.lookup(1, plate)?.id);
		expect(report.rows[2].emojiId).toBeUndefined();
	});

	it("reports one inventory per pass and counts unique pixels separately from mappings", async () => {
		const {engine, list, create} = setup();
		const [first, second] = await engine.scan([1, 1, 2]);
		expect(list).toHaveBeenCalledOnce();
		expect(first).toMatchObject({
			packId: 77, usable: 5, unique: 3, creates: 3, pending: 0, exitCode: 0, remaining: 2000,
			counts: {new: 5, unchanged: 0},
		});
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(first)))).toBe(true);
		expect(second.packId).toBe(88);
		expect(await readdir(directory)).toHaveLength(2);
		expect(create).not.toHaveBeenCalled();
		await engine.apply(admin, (await engine.plan(admin, 1, pilot)).id);
		expect(await engine.doctor(1)).toMatchObject({remaining: 1997, counts: {unchanged: 3, new: 2}, creates: 0});
		expect(await engine.doctor(2)).toMatchObject({counts: {unchanged: 0, new: 5}, creates: 0});
	});

	it("revalidates identical exports, detects changed pixels and retains removed prototypes", async () => {
		const {engine, state, create, registry} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, pilot)).id);
		const saved = await registry.read();
		const metadata = `metadata.${"c".repeat(40)}.json`;
		await writeFile(join(directory, metadata), await readFile(join(directory, assets.metadata)));
		state.pack.exportManifest = {assets: {...assets, metadata}};
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect((await engine.doctor(1)).counts?.unchanged).toBe(3);
		expect(engine.lookup(1, plate)).toBeDefined();
		const next = `metadata.${"d".repeat(40)}.json`;
		await writeFile(join(directory, next), JSON.stringify({
			item: [{name: plate.id, icon: {x: 32, y: 0, size: 32}}, {name: "broken"}],
		}));
		state.pack.exportManifest = {assets: {...assets, metadata: next}};
		expect(await engine.doctor(1)).toMatchObject({
			exitCode: 1, counts: {changed: 1, unused: 2, unavailable: 1}, creates: 0,
		});
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(await registry.read()).toEqual(saved);
		expect(create).toHaveBeenCalledTimes(3);
	});

	it("identifies remote deletions, manual edits and unresolved creates without writing", async () => {
		const {engine, inventory, create} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate, unit])).id);
		create.mockRejectedValueOnce(new Error("interrupted"));
		await expect(engine.apply(admin, (await engine.plan(admin, 1, [planet])).id)).rejects.toThrow();
		inventory.pop();
		inventory[0].name = "manual";
		const write = vi.spyOn(IconRegistry.prototype, "write");
		const report = await engine.doctor(1);
		expect(report).toMatchObject({pending: 1, counts: {missing: 2}, creates: 2, exitCode: 1});
		expect(report.rows[0]).toMatchObject({conflict: true, state: "missing"});
		expect(write).not.toHaveBeenCalled();
		expect(create).toHaveBeenCalledTimes(3);
	});

	it("keeps a reused binding live after approval of an identical re-export", async () => {
		const {engine, state, create} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		const metadata = `metadata.${"e".repeat(40)}.json`;
		await writeFile(join(directory, metadata), await readFile(join(directory, assets.metadata)));
		state.pack.exportManifest = {assets: {...assets, metadata}};
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		expect(create).toHaveBeenCalledOnce();
		expect(engine.lookup(1, plate)).toBeDefined();
	});

	it("separates unknown coverage from zero slots and never leaks upstream errors", async () => {
		const {engine, inventory, state, list} = setup();
		inventory.push(...Array.from({length: 2000}, (_, i) => ({name: "manual", id: String(i)})));
		expect(await engine.doctor(1)).toMatchObject({exitCode: 1, remaining: 0});
		list.mockRejectedValueOnce(new Error("private data"));
		const denied = await engine.doctor(1);
		expect(denied).toMatchObject({exitCode: 2, remaining: null, counts: null, usable: 5});
		expect(formatDoctor(denied)).toMatch(/Free slots unknown/);
		expect(JSON.stringify(denied)).not.toContain("private data");
		state.pack.exportManifest = undefined;
		expect(await engine.doctor(1)).toMatchObject({exitCode: 2, usable: null, counts: null, remaining: 0});
		Object.assign(state, {session: undefined});
		expect(await engine.doctor(1)).toMatchObject({applicationId: null, pending: null, exitCode: 2});
	});

	it("runs the registered CLI and returns JSON and the diagnostic exit code", async () => {
		const {engine, list} = setup();
		const root = new CommandTree({name: "root", description: ""});
		const attach = vi.fn();
		await register({plugin: {name: "chat_relay"}, hooks: {addCommands: {attach}}} as never);
		await attach.mock.calls[0][1](root);
		const commands = root.subCommands.get("chat-relay") as CommandTree;
		const icons = commands.subCommands.get("icons") as CommandTree;
		const doctor = icons.subCommands.get("doctor") as Command;
		const original = process.exitCode;
		const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			list.mockRejectedValueOnce(new Error("offline"));
			await doctor.run({instance: 1, json: true}, {
				send: (req: IconDoctorRequest) => engine.doctor(req.instanceId),
				output: {result: (_data: unknown, print: () => void) => print()},
			} as never);
			expect(process.exitCode).toBe(2);
			expect(JSON.parse(String(output.mock.calls[0][0]))).toMatchObject({exitCode: 2, packId: 77});
		} finally {
			process.exitCode = original;
			output.mockRestore();
		}
	});

	it("queues one immediate refresh when the session changes during an inventory read", async () => {
		vi.useFakeTimers();
		try {
			const first = Promise.withResolvers<void>();
			const scan = vi.fn(async () => {}).mockReturnValueOnce(first.promise);
			const stop = new AbortController();
			const watcher = watchIcons(scan, vi.fn(), stop.signal);
			watcher.connected();
			await vi.advanceTimersByTimeAsync(1);
			watcher.changed();
			watcher.connected();
			watcher.connected();
			watcher.changed();
			await vi.advanceTimersByTimeAsync(3000);
			expect(scan).toHaveBeenCalledOnce();
			first.resolve();
			await vi.advanceTimersByTimeAsync(1);
			expect(scan).toHaveBeenCalledTimes(2);
			stop.abort();
			watcher.connected();
			await vi.advanceTimersByTimeAsync(240_000);
			expect(scan).toHaveBeenCalledTimes(2);
		} finally { vi.useRealTimers(); }
	});

	it("coalesces export changes, checks periodically and stops on shutdown", async () => {
		vi.useFakeTimers();
		try {
			const scan = vi.fn(async () => {});
			const stop = new AbortController();
			const {changed} = watchIcons(scan, vi.fn(), stop.signal);
			changed();
			changed();
			await vi.advanceTimersByTimeAsync(2000);
			expect(scan).toHaveBeenCalledOnce();
			await vi.advanceTimersByTimeAsync(240_000);
			expect(scan).toHaveBeenCalledTimes(2);
			changed();
			await vi.advanceTimersByTimeAsync(2000);
			expect(scan).toHaveBeenCalledTimes(3);
			stop.abort();
			await vi.advanceTimersByTimeAsync(500_000);
			expect(scan).toHaveBeenCalledTimes(3);
		} finally { vi.useRealTimers(); }
	});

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
		expect(next.lookup(1, planet)?.id).toBe(saved.icons[2].emojiId);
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
		const alias: IconRef = {category: "space-location", id: "copy"};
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
		const plan = await engine.plan(admin, 1, [planet]);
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
