import {publishing, replay} from "./graphicsFixture.js";
import fixture from "../fixtures/chat-relay-v1.json" with {type: "json"};
import {mkdtemp, readFile, readdir, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PNG} from "pngjs";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {EmojiRateLimit, type ApplicationEmoji, type EmojiSession} from "../../discord/index.js";
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import type {IconPack} from "../../lib/iconPack.js";
import {IconRegistry, type IconRef} from "../../lib/iconRegistry.js";
import {emojiName} from "../../lib/iconTiles.js";
import {IconSync} from "../../lib/iconSync.js";
import {prototypeName} from "../../lib/iconDiff.js";
import {IconJobs} from "../../lib/iconJobs.js";
import {formatDoctor, IconDoctorRequest, IconReportSchema} from "../../lib/iconReport.js";
import {watchIcons} from "../../lib/iconWatcher.js";
import {Check as matches} from "@sinclair/typebox/value";
import {Address, CommandTree, Command, MessageRequest, type IUser} from "@clusterio/lib";
import {
	AppEmojiNamesRequest, IconJobRequest, IconPacksRequest, IconThumbnailsRequest, PackIconDoctorRequest,
	PlanIconSyncRequest, plugin, RemoveAppIconRequest, RemoveEmojiRequest, REMOVE_APP_ICON_PERMISSION,
	RemoveServerIconRequest, REMOVE_SERVER_ICON_PERMISSION,
} from "../../index.js";
import register, {commands as relayCommands} from "../../ctl.js";

const plate: IconRef = {category: "item", id: "iron-plate"};
const unit: IconRef = {category: "item", id: "processing-unit"};
const planet: IconRef = {category: "space-location", id: "nauvis"};
const pilot = [plate, unit, planet];
const app = "123456789012345678";
const admin = "operator";
const pack: IconPack = {id: 77, isDeleted: false, updatedAtMs: 1};
let directory: string;
let catalog: ReturnType<typeof publishing>;
function tile(category: string, name: string, source: string, type = category) {
	const original = fixture.icons.find(icon => icon.name === source)!;
	return {...original, type, category, name};
}
const catalogIcons = [
	tile("item", plate.id, "iron-plate"), tile("item", unit.id, "shared"), tile("item", "copy", "iron-plate"),
	tile("space-location", planet.id, "nauvis", "planet"), tile("space-location", "copy", "iron-plate"),
	tile("quality", "legendary", "nauvis"), tile("quality", "normal", "iron-plate"),
];
function lookup() {
	return exportedIconLookup(directory, catalog.provider, vi.fn());
}

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "chat-relay-icons-"));
	catalog = publishing(replay(catalogIcons), [77, 87, 88]);
});

afterEach(async () => {
	vi.restoreAllMocks();
	await rm(directory, {recursive: true, force: true});
});

function setup() {
	const inventory: ApplicationEmoji[] = [];
	let nextId = 0;
	const create = vi.fn(async (name: string, png: Buffer) => {
		const image = PNG.sync.read(png);
		expect([image.width, image.height]).toEqual([128, 128]);
		expect(name).toMatch(/^[a-z0-9_]{2,32}$/);
		const entry = {name, id: `99999999999999999${nextId}`};
		nextId += 1;
		inventory.push(entry);
		return entry;
	});
	const list = vi.fn(async () => inventory.map(entry => ({...entry})));
	const state = {
		session: {applicationId: app, generation: Symbol("bot"), list, create} as EmojiSession,
		pack: {...pack}, allowed: true,
	};
	const instancePack = vi.fn((id: number) => (id === 1 ? state.pack : {...pack, id: 88}));
	const mayManage = vi.fn((operator: string) => state.allowed && operator === admin);
	const packs = new Map([[77, state.pack], [88, {...pack, id: 88}]]);
	const restart = () => new IconSync({
		directory,
		session: () => state.session,
		pack: instancePack,
		packById: id => packs.get(id),
		mayManage,
		warn: vi.fn(),
	}, lookup());
	const engine = restart();
	const registry = new IconRegistry(directory, app);
	return {inventory, create, list, state, restart, engine, registry, instancePack, packs, mayManage};
}

async function removalSetup() {
	const world = setup();
	const {engine, inventory, state} = world;
	const remove = vi.fn(async (id: string) => {
		const index = inventory.findIndex(emoji => emoji.id === id);
		if (index < 0) { throw new Error("Already gone"); }
		inventory.splice(index, 1);
	});
	state.session = {...state.session, remove};
	const alias = {category: "item", id: "copy"} as const;
	await engine.apply(admin, (await engine.plan(admin, 1, [plate, alias, unit])).id);
	await engine.apply(admin, (await engine.plan(admin, 2, [plate])).id);
	const report = await engine.doctor({packId: 77});
	const row = report.rows.find(r => r.id === plate.id)!;
	expect(row.removal).toMatchObject({entries: 3, packs: 2});
	const request = new RemoveAppIconRequest(app, row.emojiId!, row.emojiName!, 77,
		{category: "item", id: plate.id}, row.removal!.fingerprint);
	return {...world, report, request, remove, alias, check: vi.fn()};
}

describe("Removing an individual app icon", () => {
	it("requires a dedicated permission and rejects server, bulk and incomplete requests", async () => {
		const {request} = await removalSetup();
		const checkPermission = vi.fn();
		RemoveAppIconRequest.permission({checkPermission} as unknown as IUser);
		expect(checkPermission.mock.calls.flat()).toEqual([
			"core.controller.get_config", "core.mod_pack.list", "chat_relay.channel.check",
			"core.controller.update_config", "chat_relay.icons.manage", REMOVE_APP_ICON_PERMISSION,
		]);
		expect(plugin.permissions).toContainEqual(expect.objectContaining({
			name: REMOVE_APP_ICON_PERMISSION, grantByDefault: false,
		}));
		expect(plugin.messages).toContain(RemoveAppIconRequest);
		const json = JSON.parse(JSON.stringify(request));
		expect(matches(RemoveAppIconRequest.jsonSchema, json)).toBe(true);
		expect(RemoveAppIconRequest.fromJSON(json)).toEqual(request);
		for (const extra of [{serverId: app}, {ref: [plate]}, {ref: {...plate, quality: "epic"}},
			{fingerprint: ""}, {id: "bad"}, {oldName: ""}]) {
			expect(matches(RemoveAppIconRequest.jsonSchema, {...json, ...extra})).toBe(false);
		}
	});

	it("removes one slot, all its bindings and no others, then permits a fresh add", async () => {
		const {engine, restart, request, check, remove, report, registry, alias} = await removalSetup();
		const queued = await engine.plan(admin, 1, [plate]);
		const other = engine.lookup(1, unit);
		await engine.removeAppIcon(check, request);
		expect(remove.mock.calls).toEqual([[request.id]]);
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(engine.lookup(1, alias)).toBeUndefined();
		expect(engine.lookup(2, plate)).toBeUndefined();
		expect(engine.lookup(1, unit)).toEqual(other);
		expect((await registry.read()).bindings.map(b => b.id)).toEqual([unit.id]);
		await expect(engine.apply(admin, queued.id)).rejects.toThrow();
		const fresh = restart();
		const after = await fresh.doctor({packId: 77});
		expect(after.remaining).toBe(report.remaining! + 1);
		expect(after.rows.find(row => row.id === plate.id)?.state).toBe("new");
		await expect(fresh.removeAppIcon(check, request)).rejects.toThrow();
		expect(remove).toHaveBeenCalledOnce();
		await fresh.apply(admin, (await fresh.plan(admin, 1, [plate])).id);
		expect(fresh.lookup(1, plate)?.name).toBe("iron_plate");
	});

	it.each(["changed", "unused"])("frees the slot of an emoji whose artwork is %s", async state => {
		const {engine, check, remove, registry, inventory} = await removalSetup();
		const [old] = inventory;
		catalog.publish(replay([tile("item", unit.id, "shared"),
			...(state === "changed" ? [tile("item", plate.id, "nauvis")] : [])]));
		const report = await engine.doctor({packId: 77});
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
		const row = report.rows.find(r => r.id === plate.id)!;
		expect(row).toMatchObject({state, emojiId: old.id, emojiName: old.name, removal: {entries: 3, packs: 2}});
		const args = [app, old.id, old.name, 77, {category: "item", id: plate.id}] as const;
		await expect(engine.removeAppIcon(check, new RemoveAppIconRequest(...args, "f".repeat(64)))).rejects.toThrow();
		await engine.removeAppIcon(check, new RemoveAppIconRequest(...args, row.removal!.fingerprint));
		expect(remove.mock.calls).toEqual([[old.id]]);
		expect((await registry.read()).bindings.map(b => b.id)).toEqual([unit.id]);
		const after = await engine.doctor({packId: 77});
		expect(after.remaining).toBe(report.remaining! + 1);
		expect(after.rows.find(r => r.id === plate.id)?.state).toBe(state === "changed" ? "new" : undefined);
	});

	it("refuses stale aliases, mismatched IDs and external or renamed emojis", async () => {
		const {engine, check, request, inventory, remove, registry} = await removalSetup();
		for (const change of [{applicationId: "123456789012345679"}, {packId: 99}, {id: inventory[1].id},
			{ref: unit}, {oldName: "other"}, {fingerprint: "f".repeat(64)}]) {
			const stale = {...request, ...change} as RemoveAppIconRequest;
			await expect(engine.removeAppIcon(check, stale)).rejects.toThrow();
		}
		inventory[0].name = "changed";
		await expect(engine.removeAppIcon(check, request)).rejects.toThrow();
		inventory[0].name = request.oldName;
		const data = await registry.read();
		data.bindings.push({...data.bindings[0], packId: 101});
		await registry.write(data);
		await expect(engine.removeAppIcon(check, request)).rejects.toThrow();
		expect(remove).not.toHaveBeenCalled();
	});

	it("rechecks the operator and session immediately before deletion", async () => {
		const {engine, request, remove, list, state, inventory} = await removalSetup();
		let allowed = true;
		const check = () => { if (!allowed) { throw new Error("revoked"); } };
		list.mockImplementationOnce(async () => { allowed = false; return inventory; });
		await expect(engine.removeAppIcon(check, request)).rejects.toThrow();
		allowed = true;
		list.mockImplementationOnce(async () => {
			state.session = {...state.session, generation: Symbol("replacement")};
			return inventory;
		});
		await expect(engine.removeAppIcon(check, request)).rejects.toThrow();
		expect(remove).not.toHaveBeenCalled();
	});

	it.each(["reply", "write"])("never retries a DELETE after a lost %s", async fault => {
		const {engine, check, inventory, request, remove, registry} = await removalSetup();
		const before = await registry.read();
		if (fault === "reply") {
			remove.mockImplementationOnce(async () => { inventory.shift(); throw new Error("private"); });
		} else {
			vi.spyOn(IconRegistry.prototype, "write").mockRejectedValueOnce(new Error("private"));
		}
		await expect(engine.removeAppIcon(check, request)).rejects.toThrow(/Refresh/);
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(await registry.read()).toEqual(before);
		const report = await engine.doctor({packId: 77});
		expect(report.rows.find(row => row.id === plate.id)?.state).toBe("missing");
		await expect(engine.removeAppIcon(check, request)).rejects.toThrow();
		expect(remove).toHaveBeenCalledOnce();
	});
});

describe("Registries written by 2.2", () => {
	const guild = "223456789012345678";
	const refs = [
		{category: "item", id: plate.id}, {category: "space-location", id: planet.id},
		{category: "entity", id: "steel-chest"}, {category: "virtual-signal", id: "signal-a"},
		{category: "fluid", id: "crude-oil"},
	] as const;
	const icons = [
		...catalogIcons, tile("entity", "steel-chest", "spidertron", "container"),
		tile("virtual-signal", "signal-a", "orbit"), tile("fluid", "crude-oil", "shared"),
	];

	it.each([undefined, guild])("restores, reports and removes every category for %s", async serverId => {
		catalog.publish(replay(icons));
		const {state, inventory, restart, create} = setup();
		const digests = new Map((await replay(icons).getInventory(icons.map(icon => icon.category)))
			.map(row => [`${row.category}/${row.name}`, row.digest]));
		const bindings = refs.map(ref => ({
			packId: 77, ...ref, digest: digests.get(`${ref.category}/${ref.id}`)!,
			// 2.2 stored the standard export files here. Those revisions never match a catalog.
			revision: JSON.stringify([77, "metadata.json", "spritesheet.png"]),
		}));
		bindings.push({...bindings[0], quality: "legendary"} as never);
		const named = refs.map((ref, i) => ({
			digest: bindings[i].digest, emojiId: `90000000000000000${i}`, name: `saved_${i}`,
		}));
		const suffix = serverId ? `-${serverId}` : "";
		await writeFile(join(directory, `chat-relay-icons-${app}${suffix}.json`), JSON.stringify({
			version: 1, applicationId: app, ...(serverId ? {serverId} : {}), icons: named, bindings,
		}));
		const emojis = named.map(({emojiId, name}) => ({id: emojiId, name, canRename: true}));
		if (!serverId) { inventory.push(...emojis); }
		const remove = vi.fn(async () => {});
		state.session = {...state.session, remove, server: {
			create, remove, inventory: async () => ({
				id: guild, name: "Factory", applicationId: app, capacity: 50, used: 5, canCreate: true, emojis,
			}),
		}} as never;
		const engine = restart();
		const report = await engine.doctor({packId: 77}, serverId);
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
		const saved = report.rows.filter(row => row.emojiName);
		expect(saved.map(row => row.category).sort()).toEqual(refs.map(ref => ref.category).sort());
		for (const [i, ref] of refs.entries()) {
			expect(engine.lookup(1, ref, serverId)).toMatchObject({id: named[i].emojiId});
			const row = saved.find(r => r.category === ref.category)!;
			expect(row.removal).toMatchObject({entries: i ? 1 : 2, packs: 1});
			const args = [app, row.emojiId!, row.emojiName!, 77, ref, row.removal!.fingerprint] as const;
			await (serverId
				? engine.removeServerIcon(vi.fn(), new RemoveServerIconRequest(...args, serverId, "Factory"))
				: engine.removeAppIcon(vi.fn(), new RemoveAppIconRequest(...args)));
			expect(engine.lookup(1, ref, serverId)).toBeUndefined();
		}
		expect(remove.mock.calls.map(call => call.at(serverId ? 1 : 0))).toEqual(named.map(icon => icon.emojiId));
		expect(create).not.toHaveBeenCalled();
	});
});

describe("Application emoji registry and synchronization", () => {
	it("plans a single slot for aliases and reuses the installed image for another reference", async () => {
		const {engine} = setup();
		const target = {packId: 77};
		const aliases = [plate, {...plate, id: "copy"}];
		const plan = await engine.plan(admin, target, aliases);
		expect(plan.creates).toBe(1);
		await engine.apply(admin, plan.id);
		const report = await engine.doctor(target);
		expect(report.rows.find(row => row.category === "space-location" && row.id === "copy")?.reusable).toBe(true);
		expect((await engine.plan(admin, target, [{...planet, id: "copy"}])).creates).toBe(0);
	});

	it("keeps legacy hidden bindings usable only while the artwork still matches", async () => {
		const hidden = {...plate, id: "simple-entity-with-force"};
		catalog.publish(replay([...catalogIcons, tile("item", hidden.id, "iron-plate")]));
		const {engine, registry, inventory, restart} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		const data = await registry.read();
		data.bindings.push({...data.bindings[0], ...hidden});
		await registry.write(data);
		const next = restart();
		const report = await next.doctor({packId: 77});
		expect(report.rows.some(row => row.id === hidden.id)).toBe(false);
		expect(report.rows.find(row => row.id === plate.id)?.removal?.entries).toBe(2);
		expect(next.lookup(1, hidden)).toEqual(inventory[0]);
		catalog.publish(replay([...catalogIcons, tile("item", hidden.id, "shared")]));
		const changed = restart();
		await changed.doctor({packId: 77});
		expect(changed.lookup(1, hidden)).toBeUndefined();
		expect(await registry.read()).toEqual(data);
	});

	it("excludes only placeholder items before grouping useful aliases and planning uploads", async () => {
		const excluded = ["simple-entity-with-force", "simple-entity-with-owner"];
		const extra = [...excluded, "steel-chest", "steam-engine", "burner-generator"].map(name => (
			tile("item", name, name === "steel-chest" || excluded.includes(name) ? "nauvis" : "iron-plate")
		));
		catalog.publish(replay([...catalogIcons, ...extra]));
		const {engine, create} = setup();
		const target = {packId: 77};
		const report = await engine.doctor(target);
		const ids = report.rows.map(row => row.id);
		expect(ids).toContain("steel-chest");
		for (const id of excluded) {
			expect(ids).not.toContain(id);
			for (const category of ["item", "space-location", "entity", "fluid", "virtual-signal"] as const) {
				expect(() => engine.plan(admin, target, [{category, id}])).toThrow("Invalid icon reference");
			}
		}
		const shared = report.rows.filter(row => ["steam-engine", "burner-generator"].includes(row.id));
		expect(shared).toHaveLength(2);
		expect(shared[0].imageGroup).toBeDefined();
		expect(shared[1].imageGroup).toBe(shared[0].imageGroup);
		expect(create).not.toHaveBeenCalled();
	});

	it("looks up only the current pack and bot without any Discord requests or registry writes", async () => {
		const {engine, state, create, list, registry} = setup();
		const plan = await engine.plan(admin, 1, [plate]);
		await engine.apply(admin, plan.id);
		create.mockClear();
		list.mockClear();
		const before = await registry.read();
		expect(engine.lookup(1, plate)).toBeDefined();
		expect(engine.lookup(2, plate)).toBeUndefined();
		expect(engine.lookup(1, {category: "quality", id: "legendary"})).toBeUndefined();
		// Changing the unrelated Clusterio export cannot invalidate the approved catalog.
		state.pack.exportManifest = {assets: {metadata: "changed", spritesheet: "changed"}};
		expect(engine.lookup(1, plate)).toBeDefined();
		state.session = {...state.session, generation: Symbol("new bot")};
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(list).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
		expect(await registry.read()).toEqual(before);
	});

	it("only reads on boot and recovery, even with an interrupted upload and a different bot", async () => {
		const {engine, state, restart, create, list, registry} = setup();
		const plan = await engine.plan(admin, 1, [plate]);
		await engine.apply(admin, plan.id);
		const saved = engine.lookup(1, plate);
		expect(saved).toBeDefined();
		create.mockRejectedValueOnce(new Error("interrupted"));
		const next = await engine.plan(admin, 1, [unit]);
		await expect(engine.apply(admin, next.id)).rejects.toThrow("interrupted");
		const journal = await registry.read();
		expect(journal.icons.some(icon => icon.emojiId === null)).toBe(true);
		const write = vi.spyOn(IconRegistry.prototype, "write");
		create.mockClear();
		const fresh = restart();
		list.mockRejectedValueOnce(new Error("unreachable"));
		await fresh.scan([1]);
		expect(fresh.lookup(1, plate)).toBeUndefined();
		await fresh.scan([1]);
		expect(fresh.lookup(1, plate)).toEqual(saved);
		expect(fresh.lookup(1, unit)).toBeUndefined();
		state.session = {...state.session, applicationId: "234567890123456789", generation: Symbol("other bot")};
		await fresh.scan([1]);
		expect(fresh.lookup(1, plate)).toBeUndefined();
		expect(await registry.read()).toEqual(journal);
		expect(write).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
	});

	it("allows a controller to disable all scheduled inventory reads", async () => {
		vi.useFakeTimers();
		try {
			const scan = vi.fn(async () => {});
			const stop = new AbortController();
			const watcher = watchIcons(scan, vi.fn(), stop.signal, false);
			watcher.connected();
			watcher.changed();
			await vi.advanceTimersByTimeAsync(500_000);
			expect(scan).not.toHaveBeenCalled();
			stop.abort();
		} finally { vi.useRealTimers(); }
	});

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

	it("rejects quality selections before reading or writing for either sync source", async () => {
		const {engine, create, list} = setup();
		const revision = `graphics:${"a".repeat(64)}`;
		const refs: IconRef[] = [
			{category: "quality", id: "legendary"}, {...planet, quality: "rare"},
			{...unit, quality: "normal"}, {...unit, quality: "legendary"}, {...unit, quality: "missing"},
		];
		for (const source of [1, {packId: pack.id}]) {
			for (const ref of refs) {
				const selection = [plate, ref];
				expect(matches(PlanIconSyncRequest.jsonSchema, new PlanIconSyncRequest(source, selection))).toBe(false);
				const query = new IconThumbnailsRequest(source, revision, selection);
				expect(matches(IconThumbnailsRequest.jsonSchema, query)).toBe(false);
				expect(() => engine.plan(admin, source, selection)).toThrow("Invalid icon reference");
				await expect(engine.thumbnails(source, selection, revision)).rejects.toThrow("Invalid icon reference");
			}
		}
		expect(list).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
	});

	it.each(["space-location", "planet"])("reuses duplicate %s images across categories", async key => {
		const {engine, restart, create} = setup();
		catalog.publish(replay([...catalogIcons, tile("space-location", plate.id, "shared", key)]));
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
		const aliases = Array.from({length: 398}, (_, i) => (
			tile("item", `variant-${i}`, i % 2 ? "shared" : "iron-plate")
		));
		const base = catalogIcons.filter(icon => icon.category !== "item" || icon.name !== "copy");
		catalog.publish(replay([...base, ...aliases]));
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
		expect(await readdir(directory)).toHaveLength(0);
		expect(create).not.toHaveBeenCalled();
		await engine.apply(admin, (await engine.plan(admin, 1, pilot)).id);
		expect(await engine.doctor(1)).toMatchObject({remaining: 1997, counts: {unchanged: 3, new: 2}, creates: 0});
		expect(await engine.doctor(2)).toMatchObject({counts: {unchanged: 0, new: 5}, creates: 0});
	});

	it("revalidates identical exports, detects changed pixels and retains removed prototypes", async () => {
		const {engine, create, registry} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, pilot)).id);
		const saved = await registry.read();
		catalog.publish(replay(catalogIcons));
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect((await engine.doctor(1)).counts?.unchanged).toBe(3);
		expect(engine.lookup(1, plate)).toBeDefined();
		catalog.publish(replay([tile("item", plate.id, "shared")]));
		expect(await engine.doctor(1)).toMatchObject({
			exitCode: 1, counts: {changed: 1, unused: 2, unavailable: 0}, creates: 0,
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
		const {engine, create} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		catalog.publish(replay(catalogIcons));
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
		catalog.publish();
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
		expect(await readdir(directory)).toHaveLength(0);
		selection[0] = {category: "item", id: "other"};
		await expect(engine.apply(admin, plan.id)).resolves.toMatchObject({created: 3});
		expect(create).toHaveBeenCalledTimes(3);
		const saved = await registry.read();
		expect(saved.bindings).toHaveLength(3);
		expect(JSON.stringify(saved)).not.toMatch(/base64|iVBOR|token|operator/);
		const next = restart();
		expect(next.lookup(1, plate)).toBeUndefined();
		await next.scan([1]);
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

	it("identifies the same Discord slot across packs and protects it from external deletion", async () => {
		const {engine, inventory, state} = setup();
		const remove = vi.fn();
		state.session = {...state.session, remove, rename: vi.fn()};
		for (const packId of [77, 88]) {
			await engine.apply(admin, (await engine.plan(admin, {packId}, [plate])).id);
		}
		const [emoji] = inventory;
		await expect(engine.remove(vi.fn(), new RemoveEmojiRequest(app, emoji.id, emoji.name))).rejects.toThrow();
		expect(inventory).toHaveLength(1);
		expect(engine.lookup(1, plate)).toEqual(engine.lookup(2, plate));
		expect((await engine.doctor({packId: 77})).rows).toContainEqual(expect.objectContaining({
			id: plate.id, state: "unchanged", emojiName: emoji.name, emojiId: emoji.id,
		}));
		expect(remove).not.toHaveBeenCalled();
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

	it("recreates a missing upload under the same name when that name is free", async () => {
		const {engine, inventory} = setup();
		async function addPlate() {
			const plan = await engine.plan(admin, 1, [plate]);
			await engine.apply(admin, plan.id);
			return inventory.at(-1)?.name;
		}
		expect(await addPlate()).toBe("iron_plate");
		inventory.length = 0;
		expect(await addPlate()).toBe("iron_plate");
		inventory[0] = {id: "111111111111111111", name: "IRON_PLATE"};
		expect(await addPlate()).toBe("iron_plate_2");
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

	it("restores approved bindings after a restart unless the catalog shows different pixels", async () => {
		const {engine, restart, create} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate, unit])).id);
		const next = restart();
		catalog.publish(replay([tile("item", plate.id, "shared"), tile("item", unit.id, "shared")]));
		await next.scan([1]);
		expect(next.lookup(1, plate)).toBeUndefined();
		expect(next.lookup(1, unit)).toBeDefined();
		catalog.publish();
		expect(next.lookup(1, unit)).toBeUndefined();
		await next.scan([1]);
		expect(next.lookup(1, plate)).toBeDefined();
		expect(next.lookup(1, unit)).toBeDefined();
		expect(create).toHaveBeenCalledTimes(2);
	});

	it("keeps other packs without a catalog working when only one pack is checked", async () => {
		const {engine, restart, state} = setup();
		await engine.apply(admin, (await engine.plan(admin, 2, [plate])).id);
		catalog = publishing(replay(catalogIcons), [77]);
		const fresh = restart();
		await fresh.scan([{packId: 77}]);
		expect(fresh.lookup(2, plate)).toMatchObject({name: "iron_plate"});
		expect(fresh.lookup(1, plate)).toBeUndefined();
		expect(state.session.create).toHaveBeenCalledOnce();
	});

	it("does not bring back a changed emoji when only another pack is checked", async () => {
		const {engine} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		const replacement = [tile("item", plate.id, "nauvis"), tile("item", unit.id, "shared")];
		catalog.publish(replay(replacement));
		await engine.doctor(1);
		expect(engine.lookup(1, plate)).toBeUndefined();
		catalog.publish(replay(replacement));
		await engine.doctor(2);
		expect(engine.lookup(1, plate)).toBeUndefined();
	});

	it("stops using an emoji as soon as its pack is deleted", async () => {
		const {engine, restart, state} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		catalog = publishing(replay(catalogIcons), []);
		const fresh = restart();
		await fresh.scan([1]);
		expect(fresh.lookup(1, plate)).toBeDefined();
		state.pack.isDeleted = true;
		expect(fresh.lookup(1, plate)).toBeUndefined();
	});

	it("isolates applications and fails closed when inventory disappears", async () => {
		const {engine, state, list} = setup();
		const plan = await engine.plan(admin, 1, [plate]);
		await engine.apply(admin, plan.id);
		list.mockRejectedValueOnce(new Error("offline"));
		expect(await engine.scan([1])).toMatchObject([{counts: null, remaining: null, exitCode: 2}]);
		expect(engine.lookup(1, plate)).toBeUndefined();
		await engine.scan([1]);
		expect(engine.lookup(1, plate)).toBeDefined();
		state.session = {...state.session, applicationId: "111111111111111111", generation: Symbol("other app")};
		expect(engine.lookup(1, plate)).toBeUndefined();
		await engine.scan([1]);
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

const serverId = "223456789012345678";
const elsewhere = "323456789012345678";
const target = {packId: pack.id};
const variant = {...unit, quality: "legendary"};

async function legacyApp() {
	const ctx = setup();
	const plan = await ctx.engine.plan(admin, target, [plate, {...plate, id: "copy"}, planet]);
	await ctx.engine.apply(admin, plan.id);
	const data = await ctx.registry.read();
	for (const icon of data.icons) {
		delete icon.name;
		ctx.inventory.find(e => e.id === icon.emojiId)!.name = emojiName(icon.digest);
	}
	await ctx.registry.write(data);
	const rename = vi.fn(async (id: string, name: string) => {
		const entry = ctx.inventory.find(e => e.id === id)!;
		entry.name = name;
		return {...entry};
	});
	ctx.state.session.rename = rename;
	const check = vi.fn();
	const engine = ctx.restart();
	return {...ctx, engine, rename, check, data};
}

describe("readable application emoji migration", () => {
	const preview = () => new AppEmojiNamesRequest(app, pack.id, false);
	it("uses Discord-safe prototype names and keeps suffixes inside the length limit", () => {
		const name = (id: string, ...taken: string[]) => prototypeName({...plate, id}, new Set(taken));
		expect(name("iron-ore")).toBe("iron_ore");
		expect(name("Iron.Ore", "iron_ore", "iron_ore_2")).toBe("iron_ore_3");
		expect(name("x")).toBe("item_x");
		expect(name("鉄")).toBe("item_icon");
		const full = "a".repeat(32);
		expect(name(`${full}x`)).toBe(full);
		expect(name(`${full}x`, full)).toBe(`${"a".repeat(30)}_2`);
	});

	it("previews by default and only submits explicit batches for the requested application", async () => {
		const icons = relayCommands.subCommands.get("icons") as CommandTree;
		const names = icons.subCommands.get("names") as Command;
		const plan = Array.from({length: 9}, (_, i) => ({id: app + i, name: `item_${i}`, oldName: "old_name"}));
		const result = vi.fn();
		const send = vi.fn(async (req: AppEmojiNamesRequest) => req.changes ?? plan);
		const ctl = {send, output: {result}} as never;
		const options = {application: app, pack: pack.id};
		await names.run(options, ctl);
		expect(send.mock.calls).toEqual([[preview()]]);
		expect(result).toHaveBeenCalledWith({...options, applied: false, restore: false, changes: plan});
		send.mockClear();
		await names.run({...options, apply: true, restore: true}, ctl);
		const batches = [undefined, plan.slice(0, 8), plan.slice(8)];
		expect(send.mock.calls).toEqual(batches.map(rows => [new AppEmojiNamesRequest(app, pack.id, true, rows)]));
	});

	it("stops before the first write if Discord changes after planning", async () => {
		const {engine, registry, inventory, list, rename, check, data} = await legacyApp();
		const plan = await engine.names(check, preview());
		list.mockResolvedValueOnce(structuredClone(inventory))
			.mockResolvedValueOnce([...inventory, {id: elsewhere, name: "IRON_PLATE"}]);
		await expect(engine.names(check, new AppEmojiNamesRequest(app, pack.id, false, plan))).rejects.toThrow();
		expect(rename).not.toHaveBeenCalled();
		expect(await registry.read()).toEqual(data);
	});

	it("previews without writes, renames each verified image once and restores the same IDs", async () => {
		const {engine, registry, inventory, rename, check, data, restart} = await legacyApp();
		const before = structuredClone(inventory);
		const plan = await engine.names(check, preview());
		expect(plan.map(change => change.name)).toEqual(["iron_plate", "nauvis"]);
		expect(await registry.read()).toEqual(data);
		expect(rename).not.toHaveBeenCalled();
		const apply = new AppEmojiNamesRequest(app, pack.id, false, plan);
		expect(matches(AppEmojiNamesRequest.jsonSchema, apply)).toBe(true);
		expect(matches(AppEmojiNamesRequest.jsonSchema, {...apply, serverId})).toBe(false);
		expect(AppEmojiNamesRequest.fromJSON(JSON.parse(JSON.stringify(apply)))).toEqual(apply);
		await engine.names(check, apply);
		expect(rename).toHaveBeenCalledTimes(2);
		expect(inventory.map(e => e.id)).toEqual(before.map(e => e.id));
		expect(engine.lookup(1, {...plate, id: "copy"})).toEqual(inventory[0]);
		const next = restart();
		await next.scan([1]);
		expect(next.lookup(1, plate)?.name).toBe("iron_plate");
		expect(await next.names(check, preview())).toEqual([]);
		const undo = await next.names(check, new AppEmojiNamesRequest(app, pack.id, true));
		await next.names(check, new AppEmojiNamesRequest(app, pack.id, true, undo));
		expect(inventory).toEqual(before);
		expect(await registry.read()).toEqual(data);
	});

	it("excludes unverified and external records and rejects a changed plan, bot or permissions", async () => {
		const {engine, inventory, rename, check, state} = await legacyApp();
		inventory[0].name = "manual";
		inventory.push({id: elsewhere, name: "NAUVIS"});
		const plan = await engine.names(check, preview());
		expect(plan.map(e => e.name)).toEqual(["nauvis_2"]);
		const changed = new AppEmojiNamesRequest(app, pack.id, false, [{...plan[0], name: "other"}]);
		await expect(engine.names(check, changed)).rejects.toThrow();
		const apply = new AppEmojiNamesRequest(app, pack.id, false, plan);
		await expect(engine.names(() => { throw new Error("Denied"); }, apply)).rejects.toThrow();
		state.session = {...state.session, applicationId: elsewhere};
		await expect(engine.names(check, apply)).rejects.toThrow();
		expect(rename).not.toHaveBeenCalled();
	});

	it("recovers an ambiguous rename by ID on the next explicit apply without replay", async () => {
		const {engine, registry, inventory, rename, check, restart} = await legacyApp();
		const [change] = await engine.names(check, preview());
		rename.mockImplementationOnce(async (_id, name) => {
			expect((await registry.read()).icons[0].pendingName).toBe(name);
			inventory[0].name = name;
			throw new Error("timeout");
		});
		await expect(engine.names(check, new AppEmojiNamesRequest(app, pack.id, false, [change]))).rejects.toThrow();
		const next = restart();
		await next.scan([1]);
		expect(next.lookup(1, plate)).toEqual(inventory[0]);
		const plan = await next.names(check, preview());
		await next.names(check, new AppEmojiNamesRequest(app, pack.id, false, plan));
		expect(rename).toHaveBeenCalledTimes(2);
		expect((await registry.read()).icons[0].pendingName).toBeUndefined();
	});

	it.each([true, false])("keeps both names if a reversal fails after a lost reply (restore %s)", async restore => {
		const {engine, inventory, rename, check, restart} = await legacyApp();
		const first = async (reverse: boolean, context = engine) => {
			const [change] = await context.names(check, new AppEmojiNamesRequest(app, pack.id, reverse));
			expect(change?.id).toBe(inventory[0].id);
			return context.names(check, new AppEmojiNamesRequest(app, pack.id, reverse, [change]));
		};
		if (restore) { await first(false); }
		rename.mockImplementationOnce(async (_id, name) => {
			inventory[0].name = name;
			throw new Error("Lost response");
		}).mockRejectedValueOnce(new Error("Interrupted before write"));
		await expect(first(restore)).rejects.toThrow("Preview again");
		await expect(first(!restore)).rejects.toThrow("Preview again");
		const next = restart();
		await next.scan([1]);
		expect(next.lookup(1, plate)).toEqual(inventory[0]);
		await first(!restore, next);
		expect(inventory[0].name === "iron_plate").toBe(restore);
	});
});

function withServer() {
	const mocks = setup();
	const server = {
		id: serverId, name: "Factory", applicationId: app, capacity: 50, used: 48, canCreate: true,
		emojis: [] as ApplicationEmoji[],
	};
	const listServer = vi.fn(async (id: string) => {
		expect(id).toBe(serverId);
		return structuredClone(server);
	});
	const upload = vi.fn(async (id: string, name: string, png: Buffer) => {
		expect(id).toBe(serverId);
		expect(PNG.sync.read(png).width).toBe(128);
		expect(name).toMatch(/^[a-z0-9_]{2,32}$/);
		const emoji = {id: String(700000000000000000n + BigInt(server.used)), name};
		server.used += 1;
		server.emojis.push(emoji);
		return emoji;
	});
	mocks.state.session = {...mocks.state.session, server: {inventory: listServer, create: upload}};
	return {...mocks, server, listServer, upload};
}

describe("Server emoji synchronization", () => {
	it("requires dedicated server removal access and an explicit server target", async () => {
		const {request} = await removalSetup();
		const checkPermission = vi.fn();
		RemoveServerIconRequest.permission({checkPermission} as unknown as IUser);
		expect(checkPermission.mock.calls.flat()).toEqual([
			"core.controller.get_config", "core.mod_pack.list", "chat_relay.channel.check",
			"core.controller.update_config", "chat_relay.icons.manage", "chat_relay.server_emojis.manage",
			REMOVE_SERVER_ICON_PERMISSION,
		]);
		expect(plugin.permissions).toContainEqual(expect.objectContaining({
			name: REMOVE_SERVER_ICON_PERMISSION, grantByDefault: false,
		}));
		expect(plugin.messages).toContain(RemoveServerIconRequest);
		const json = {...request, serverId, serverName: "Factory"};
		expect(matches(RemoveServerIconRequest.jsonSchema, json)).toBe(true);
		expect(RemoveServerIconRequest.fromJSON(json)).toEqual(json);
		expect(matches(RemoveServerIconRequest.jsonSchema, request)).toBe(false);
		expect(matches(RemoveAppIconRequest.jsonSchema, json)).toBe(false);
	});

	it("rechecks each server slot, its aliases and permissions without touching the app", async () => {
		const {engine, state, server, registry} = withServer();
		const remove = vi.fn(async (_guild: string, id: string) => {
			server.emojis = server.emojis.filter(e => e.id !== id);
		});
		state.session.server!.remove = remove;
		state.session.remove = vi.fn();
		const source = {packId: 77};
		await engine.apply(admin, (await engine.plan(admin, source, [plate])).id);
		const refs = [plate, {...plate, id: "copy"}, unit];
		await engine.apply(admin, (await engine.plan(admin, source, refs, serverId)).id);
		const appData = await registry.read();
		const read = async () => (await engine.doctor(source, serverId)).rows.find(row => row.id === plate.id)!;
		expect((await read()).removal).toBeUndefined();
		const first = server.emojis[0];
		first.canRename = true;
		const row = await read();
		expect(row.removal).toMatchObject({entries: 2, packs: 1});
		const request = new RemoveServerIconRequest(app, first.id, first.name, 77,
			{category: "item", id: plate.id}, row.removal!.fingerprint, serverId, server.name);
		const check = vi.fn();
		first.canRename = false;
		await expect(engine.removeServerIcon(check, request)).rejects.toThrow();
		first.canRename = true;
		server.name = "Changed";
		await expect(engine.removeServerIcon(check, request)).rejects.toThrow();
		server.name = request.serverName;
		await expect(engine.removeServerIcon(() => { throw new Error("Revoked"); }, request)).rejects.toThrow();
		expect(remove).not.toHaveBeenCalled();
		await engine.removeServerIcon(check, request);
		await expect(engine.removeServerIcon(check, request)).rejects.toThrow();
		expect(remove).toHaveBeenCalledExactlyOnceWith(serverId, first.id);
		expect(state.session.remove).not.toHaveBeenCalled();
		expect(await registry.read()).toEqual(appData);
		expect(engine.lookup(1, plate, serverId)).toEqual(engine.lookup(1, plate));
		expect((await new IconRegistry(directory, app, serverId).read()).bindings).toMatchObject([{id: unit.id}]);
	});

	it.each([undefined, serverId])("creates readable names, preserving IDs and avoiding collisions on %s", async id => {
		const {engine, restart, inventory, server} = withServer();
		const remote = id ? server.emojis : inventory;
		remote.push({name: "IRON_PLATE", id: "800000000000000001"});
		const plan = await engine.plan(admin, target, [plate, unit], id);
		await engine.apply(admin, plan.id);
		expect(remote.map(e => e.name)).toEqual(["IRON_PLATE", "iron_plate_2", "processing_unit"]);
		const next = restart();
		await next.scan([1], id);
		expect(next.lookup(1, plate, id)).toEqual(remote[1]);
		expect(next.lookup(1, unit, id)).toEqual(remote[2]);
		expect((await next.plan(admin, target, [plate, unit], id)).creates).toBe(0);
	});

	it.each([undefined, serverId])("reports the verified Discord name for bound aliases on %s", async id => {
		const {engine, restart, inventory, server} = withServer();
		const alias = {...planet, id: "copy"};
		const plan = await engine.plan(admin, target, [alias, plate], id);
		expect(plan.creates).toBe(1);
		await engine.apply(admin, plan.id);
		const [emoji] = id ? server.emojis : inventory;
		const next = restart();
		const report = await next.doctor(target, id);
		const bound = report.rows.filter(row => row.state === "unchanged");
		expect(bound.map(row => row.emojiId)).toEqual([emoji.id, emoji.id]);
		expect(next.lookup(1, alias, id)).toEqual(next.lookup(1, plate, id));
		expect(bound.map(row => row.emojiName)).toEqual([emoji.name, emoji.name]);
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
		const rowSchema = IconReportSchema.properties.rows.items;
		expect(matches(rowSchema, {...bound[0], emojiName: undefined})).toBe(true);
		expect(matches(rowSchema, {...bound[0], emojiName: "<:unsafe:123>"})).toBe(false);
		// The item named "copy" shares these pixels but was never bound.
		const unbound = report.rows.find(row => row.category === "item" && row.id === "copy")!;
		expect(unbound.state).toBe("new");
		expect(unbound.emojiName).toBeUndefined();
		emoji.name = "renamed_by_owner";
		const stale = await next.doctor(target, id);
		expect(stale.counts?.missing).toBe(2);
		expect(stale.rows.every(row => !row.emojiId && !row.emojiName)).toBe(true);
	});

	it.each([undefined, serverId])("preserves old badges but uses only base bindings on destination %s", async id => {
		const {engine, restart, inventory, server, create, upload} = withServer();
		const registry = new IconRegistry(directory, app, id);
		const old = await registry.read();
		const revision = (await engine.doctor(target, id)).revision!;
		const images = lookup();
		await images.prepare(pack);
		const [art] = await images.selection(pack, [variant], revision);
		const digest = art.digest!;
		const name = id ? `legendary_unit_${digest.slice(0, 8)}` : emojiName(digest);
		const emoji = {id: "888888888888888888", name};
		(id ? server.emojis : inventory).push(emoji);
		if (id) { server.used += 1; }
		old.icons.push({digest, emojiId: emoji.id, ...(id && {name})});
		old.bindings.push(
			{packId: pack.id, ...variant, digest, revision},
			{packId: pack.id, category: "quality", id: "legendary", digest, revision},
		);
		await registry.write(old);
		const next = restart();
		await next.scan([1], id);
		expect(next.lookup(1, variant, id)).toBeUndefined();
		expect(next.lookup(1, {category: "quality", id: "legendary"}, id)).toBeUndefined();
		const before = await next.doctor(target, id);
		expect(before).toMatchObject({qualities: [], usable: 5, used: id ? 49 : 1, counts: {unused: 0, new: 5}});
		expect(before.rows).toHaveLength(5);
		expect(before.rows.every(row => !row.quality && row.category !== "quality")).toBe(true);
		expect(await registry.read()).toEqual(old);

		const review = await next.plan(admin, target, [unit], id);
		expect(review.creates).toBe(1);
		// Planning also renews the cache, without comparing each binding to the export.
		expect(next.lookup(1, variant, id)).toBeUndefined();
		expect(next.lookup(1, {category: "quality", id: "legendary"}, id)).toBeUndefined();
		await next.apply(admin, review.id);
		expect((await next.doctor(target, id)).counts).toMatchObject({unchanged: 1, unused: 0});
		const base = next.lookup(1, unit, id);
		expect(base).toBeDefined();
		expect(base).not.toEqual(emoji);
		expect(next.lookup(1, variant, id)).toEqual(base);
		expect(next.lookup(1, {...unit, quality: "modded"}, id)).toEqual(base);
		expect(create).toHaveBeenCalledTimes(id ? 0 : 1);
		expect(upload).toHaveBeenCalledTimes(id ? 1 : 0);
		const after = await registry.read();
		expect(after.bindings.slice(0, 2)).toEqual(old.bindings);
		expect(after.icons[0]).toEqual(old.icons[0]);
	});

	it("reviews export pixels directly, deduplicates and restores the server journal independently", async () => {
		const {engine, create, list, server, upload, restart, registry, instancePack, mayManage} = withServer();
		const report = await engine.doctor(target, serverId);
		expect(report).toMatchObject({server: {id: serverId, name: "Factory", capacity: 50, canCreate: true},
			remaining: 2, used: 48, counts: {new: 5}});
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
		const refs = [plate, {...plate, id: "copy"}, unit];
		const plan = await engine.plan(admin, target, refs, serverId);
		expect(plan).toMatchObject({serverId, serverName: "Factory", creates: 2, remaining: 2});
		expect(plan.rows.map(r => r.action)).toEqual(["create", "reuse", "create"]);
		expect(mayManage).toHaveBeenCalledWith(admin, target, serverId);
		expect(upload).not.toHaveBeenCalled();
		expect(await readdir(directory)).toHaveLength(0);
		const jobs = new IconJobs(engine, vi.fn());
		const job = jobs.start(admin, plan.id);
		expect(job).toMatchObject({serverId, serverName: "Factory", total: 2});
		await vi.waitFor(() => expect(jobs.status(admin)).toMatchObject({state: "complete", created: 2}));
		expect(instancePack).not.toHaveBeenCalled();
		expect(server.emojis[0].name).toContain("iron_plate");
		expect(server.emojis[1].name).toContain("processing_unit");
		expect(list).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
		expect((await registry.read()).bindings).toEqual([]);
		expect(engine.lookup(1, plate, serverId)).toEqual(server.emojis[0]);
		expect(engine.lookup(1, variant, serverId)).toEqual(server.emojis[1]);
		expect(engine.lookup(1, variant)).toBeUndefined();
		expect(engine.lookup(1, plate, elsewhere)).toBeUndefined();
		const next = restart();
		expect(await next.registeredServers()).toEqual([serverId]);
		expect((await next.scan([1, 2], serverId))[0]).toMatchObject({counts: {unchanged: 3}, remaining: 0});
		expect(next.lookup(1, plate, serverId)).toEqual(server.emojis[0]);
		expect(next.lookup(2, plate, serverId)).toBeUndefined();
		const again = await next.plan(admin, target, refs, serverId);
		expect(again.creates).toBe(0);
		await next.apply(admin, again.id);
		expect(upload).toHaveBeenCalledTimes(2);
	});

	it("prefers the server in its own guild, falling back to the independently verified app", async () => {
		const {engine, server, inventory, listServer, state} = withServer();
		await engine.apply(admin, (await engine.plan(admin, target, [plate])).id);
		await engine.apply(admin, (await engine.plan(admin, target, [plate], serverId)).id);
		expect(engine.lookup(1, plate, serverId)).toEqual(server.emojis[0]);
		expect(engine.lookup(1, plate, elsewhere)).toEqual(inventory[0]);
		await engine.scan([1]);
		expect(engine.lookup(1, plate, serverId)).toEqual(server.emojis[0]);
		server.emojis[0].usable = false;
		const report = await engine.doctor(target, serverId);
		expect(report.rows[0]).toMatchObject({conflict: true, state: "missing"});
		expect(engine.lookup(1, plate, serverId)).toEqual(inventory[0]);
		server.emojis[0].usable = true;
		await engine.scan([1], serverId);
		expect(engine.lookup(1, plate, serverId)?.id).toEqual(server.emojis[0].id);
		listServer.mockRejectedValueOnce(new Error("private"));
		const failure = await engine.doctor(target, serverId);
		expect(failure).toMatchObject({counts: null, remaining: null, exitCode: 2});
		expect(JSON.stringify(failure)).not.toContain("private");
		expect(engine.lookup(1, plate, serverId)).toEqual(inventory[0]);
		state.session = {...state.session, generation: Symbol("replacement")};
		expect(engine.lookup(1, plate, serverId)).toBeUndefined();
	});

	it("does not adopt a server emoji by name after an uncertain result, including from another alias", async () => {
		const {engine, upload, restart, server} = withServer();
		const create = upload.getMockImplementation()!;
		upload.mockImplementationOnce(async (...args) => {
			await create(...args);
			throw new Error("lost response");
		});
		const plan = await engine.plan(admin, target, [plate], serverId);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("lost response");
		const next = restart();
		const review = await next.plan(admin, target, [{...plate, id: "copy"}], serverId);
		expect(review.rows[0].action).toBe("conflict");
		expect(next.lookup(1, plate, serverId)).toBeUndefined();
		server.emojis[0].name = server.emojis[0].name.toUpperCase();
		server.emojis[0].usable = false;
		const reserved = await next.plan(admin, target, [plate], serverId);
		expect(reserved.rows[0].action).toBe("conflict");
		await expect(next.apply(admin, reserved.id)).rejects.toThrow("Blocked");
		expect(upload).toHaveBeenCalledOnce();
	});

	it("drops stale server lookups when inventory fails during review and keeps the app fallback", async () => {
		const {engine, inventory, listServer} = withServer();
		await engine.apply(admin, (await engine.plan(admin, target, [plate])).id);
		await engine.apply(admin, (await engine.plan(admin, target, [plate], serverId)).id);
		listServer.mockRejectedValueOnce(new Error("offline"));
		await expect(engine.plan(admin, target, [plate], serverId)).rejects.toThrow();
		expect(engine.lookup(1, plate, serverId)).toEqual(inventory[0]);
	});

	it("does not scan a previous bot's server through a new authenticated session", async () => {
		const {engine, state, listServer} = withServer();
		const scan = engine.scan([1], serverId);
		state.session = {...state.session, generation: Symbol("new bot")};
		await expect(scan).rejects.toThrow("Bot changed");
		expect(listServer).not.toHaveBeenCalled();
	});

	it("stops between uploads if a server changes and reuses confirmed creates on the next review", async () => {
		const {engine, server, upload} = withServer();
		const plan = await engine.plan(admin, target, [plate, unit], serverId);
		const send = upload.getMockImplementation()!;
		upload.mockImplementationOnce(async (...args) => {
			server.name = "New name";
			return send(...args);
		});
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Server inventory changed");
		expect(upload).toHaveBeenCalledOnce();
		const retry = await engine.plan(admin, target, [plate, unit], serverId);
		expect(retry).toMatchObject({serverName: "New name", creates: 1, remaining: 1});
		await engine.apply(admin, retry.id);
		expect(upload).toHaveBeenCalledTimes(2);
	});

	it.each(["id", "app", "rename", "access", "permission", "capacity", "inventory", "bot"])(
		"refuses server review after a change to %s", async change => {
			const {engine, state, server, upload, create} = withServer();
			const plan = await engine.plan(admin, target, [plate], serverId);
			if (change === "id") { server.id = elsewhere; }
			if (change === "app") { server.applicationId = elsewhere; }
			if (change === "rename") { server.name = "Different"; }
			if (change === "access") { server.canCreate = false; }
			if (change === "permission") { state.allowed = false; }
			if (change === "capacity") { server.capacity += 1; }
			if (change === "inventory") { server.emojis.push({name: "manual", id: elsewhere}); }
			if (change === "bot") { state.session = {...state.session, generation: Symbol("new bot")}; }
			await expect(engine.apply(admin, plan.id)).rejects.toThrow();
			expect(upload).not.toHaveBeenCalled();
			expect(create).not.toHaveBeenCalled();
			expect(await readdir(directory)).toHaveLength(0);
		},
	);

	it("keeps inspection read-only without create access and refuses an oversized job before writing", async () => {
		const {engine, server, upload} = withServer();
		server.canCreate = false;
		expect((await engine.doctor(target, serverId)).server?.canCreate).toBe(false);
		await expect(engine.plan(admin, target, [plate], serverId)).rejects.toThrow();
		server.canCreate = true;
		const plan = await engine.plan(admin, target, pilot, serverId);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("capacity");
		expect(upload).not.toHaveBeenCalled();
		expect(await readdir(directory)).toHaveLength(0);
	});

	it("retries a limited second preflight without replaying the first upload or leaving pending entries", async () => {
		const {engine, upload, listServer} = withServer();
		const plan = await engine.plan(admin, target, [plate, unit], serverId);
		const send = upload.getMockImplementation()!;
		upload.mockImplementationOnce(async (...args) => {
			const emoji = await send(...args);
			listServer.mockRejectedValueOnce(new EmojiRateLimit(2));
			return emoji;
		});
		await expect(engine.apply(admin, plan.id)).resolves.toMatchObject({created: 2});
		expect(upload).toHaveBeenCalledTimes(2);
		const data = await new IconRegistry(directory, app, serverId).read();
		expect(data.bindings).toHaveLength(2);
		expect(data.icons.every(entry => entry.emojiId)).toBe(true);
	});

	it("recovers from rate limits on dashboard, review and apply inventory reads", async () => {
		const {engine, listServer, upload} = withServer();
		listServer.mockRejectedValueOnce(new EmojiRateLimit(1));
		expect((await engine.doctor(target, serverId)).server?.id).toBe(serverId);
		listServer.mockRejectedValueOnce(new EmojiRateLimit(1));
		const plan = await engine.plan(admin, target, [plate], serverId);
		expect(upload).not.toHaveBeenCalled();
		listServer.mockRejectedValueOnce(new EmojiRateLimit(1));
		await engine.apply(admin, plan.id);
		expect(upload).toHaveBeenCalledOnce();
	});

	it("stops an apply inventory retry immediately when cancelled", async () => {
		const {engine, listServer, upload} = withServer();
		const plan = await engine.plan(admin, target, [plate], serverId);
		const controller = new AbortController();
		listServer.mockClear().mockImplementationOnce(async () => {
			setTimeout(() => controller.abort(), 5);
			throw new EmojiRateLimit(1000);
		});
		await expect(engine.apply(admin, plan.id, controller.signal)).rejects.toMatchObject({name: "AbortError"});
		expect(listServer).toHaveBeenCalledOnce();
		expect(upload).not.toHaveBeenCalled();
	});

	it("honors lost permissions when retrying a server preflight", async () => {
		const {engine, listServer, server, upload} = withServer();
		const plan = await engine.plan(admin, target, [plate], serverId);
		listServer.mockImplementationOnce(listServer.getMockImplementation()!).mockImplementationOnce(async () => {
			server.canCreate = false;
			throw new EmojiRateLimit(1);
		});
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Server inventory changed");
		expect(upload).not.toHaveBeenCalled();
	});

	it("shares one bounded retry budget across preflight and create", async () => {
		const {engine, listServer, upload} = withServer();
		const plan = await engine.plan(admin, target, [plate], serverId);
		listServer.mockImplementationOnce(listServer.getMockImplementation()!)
			.mockRejectedValueOnce(new EmojiRateLimit(1));
		upload.mockRejectedValue(new EmojiRateLimit(1));
		await expect(engine.apply(admin, plan.id)).rejects.toBeInstanceOf(EmojiRateLimit);
		expect(upload).toHaveBeenCalledTimes(2);
	});

	it("revalidates Discord permissions after rate limiting before retrying a create", async () => {
		const {engine, upload, server} = withServer();
		const plan = await engine.plan(admin, target, [plate], serverId);
		upload.mockImplementationOnce(async () => {
			server.canCreate = false;
			throw new EmojiRateLimit(1);
		});
		await expect(engine.apply(admin, plan.id)).rejects.toThrow();
		expect(upload).toHaveBeenCalledOnce();
	});

	it("rejects unsafe filenames and foreign registries without crossing server or bot boundaries", async () => {
		const {engine, listServer, state} = withServer();
		expect(() => new IconRegistry(directory, app, "../bad")).toThrow();
		await engine.apply(admin, (await engine.plan(admin, target, [plate], serverId)).id);
		const file = join(directory, `chat-relay-icons-${app}-${serverId}.json`);
		const data = await readFile(file, "utf8");
		await writeFile(`${file}.backup`, data);
		await writeFile(join(directory, `chat-relay-icons-${elsewhere}-${serverId}.json`), data);
		expect(await engine.registeredServers()).toEqual([serverId]);
		await writeFile(file, JSON.stringify({...JSON.parse(data), serverId: elsewhere}));
		await expect(engine.plan(admin, target, [plate], serverId)).rejects.toThrow("registry");
		state.session = {...state.session, applicationId: "423456789012345678", generation: Symbol("other app")};
		listServer.mockClear();
		expect(await engine.registeredServers()).toEqual([]);
		expect(listServer).not.toHaveBeenCalled();
	});
});
