import {mkdtemp, readdir, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Check as matches} from "@sinclair/typebox/value";
import {AssetLibrary, type AssetSnapshot, type IconQuery} from "@solarcloud7/clusterio-asset-library";
import {PNG} from "pngjs";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import fixture from "../fixtures/chat-relay-v1.json" with {type: "json"};
import {checkedUser} from "../fakes.js";
import type {ApplicationEmoji} from "../../discord/index.js";
import {IconThumbnailsRequest, plugin, THUMBNAIL_BATCH} from "../../index.js";
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import {formatDoctor, IconReportSchema} from "../../lib/iconReport.js";
import {IconSync} from "../../lib/iconSync.js";
import {pixelDigest} from "../../lib/iconTiles.js";
import {
	decode, pack, planet, plate, publishing, replay, variant, writeCatalog, writeLocale,
} from "./graphicsFixture.js";

let directory: string;
beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "chat-relay-contract-"));
	await writeLocale(directory);
});
afterEach(async () => {
	await rm(directory, {recursive: true, force: true});
});

function harness(reader: AssetSnapshot = replay()) {
	const control = publishing(reader);
	const remote: ApplicationEmoji[] = [];
	const create = vi.fn(async (name: string, _png: Buffer) => {
		const emoji = {name, id: String(900000000000000000n + BigInt(remote.length))};
		remote.push(emoji);
		return emoji;
	});
	const session = {
		applicationId: "123456789012345678", generation: Symbol("bot"), create,
		list: vi.fn(async () => [...remote]),
	};
	const images = exportedIconLookup(directory, control.provider, vi.fn());
	let active = pack;
	const engine = new IconSync({
		directory, session: () => session, pack: () => active, mayManage: id => id === "operator", warn: vi.fn(),
		packById: id => (id === pack.id ? pack : undefined),
	}, images);
	return {...control, engine, images, create, session, reassign() { active = {...pack, id: 43}; }};
}

it("batches only uncached thumbnails and keeps badges, sizes and generations separate", async () => {
	const reader = replay();
	const getIcons = vi.fn((queries: readonly IconQuery[]) => Promise.all(queries.map(reader.getIcon)));
	const snapshot = {...reader, getIcons};
	const {images, publish} = harness(snapshot);
	const revision = (await images.prepare(pack))!;
	const first = await images.thumbnails(pack, [plate, planet, plate], revision, 64);
	expect(first[0]).toBe(first[2]);
	expect(getIcons).toHaveBeenCalledOnce();
	expect(getIcons.mock.calls[0][0]).toHaveLength(2);
	expect(await images.thumbnails(pack, [planet, plate], revision, 64)).toEqual([first[1], first[0]]);
	expect(getIcons).toHaveBeenCalledOnce();
	const [small] = await images.thumbnails(pack, [plate], revision);
	expect(decode(small!).width).toBe(32);
	const [badged] = await images.thumbnails(pack, [variant], revision, 64);
	expect(badged).toBeTruthy();
	expect(badged).not.toBe(first[0]);
	publish(snapshot);
	await expect(images.thumbnails(pack, [plate], revision, 64)).rejects.toThrow("Export changed");
	await images.thumbnails(pack, [plate], (await images.prepare(pack))!, 64);
	expect(getIcons).toHaveBeenCalledTimes(4);
});

it("keeps good thumbnails and retries failed tiles without caching gaps", async () => {
	const reader = replay();
	const getIcons = vi.fn((queries: readonly IconQuery[]) => Promise.all(queries.map(reader.getIcon)));
	getIcons.mockImplementationOnce(async queries => [undefined, await reader.getIcon(queries[1])]);
	const snapshot = {...reader, getIcons};
	const {images} = harness(snapshot);
	const revision = (await images.prepare(pack))!;
	const read = () => images.thumbnails(pack, [plate, planet], revision, 64);
	const first = await read();
	expect(first[0]).toBeNull();
	expect(first[1]).toBeTruthy();
	expect((await read())[0]).toBeTruthy();
	expect(getIcons.mock.calls[1][0]).toHaveLength(1);
});

it("retries a failed batch and rejects results revoked during a read", async () => {
	const reader = replay();
	const getIcons = vi.fn((queries: readonly IconQuery[]) => Promise.all(queries.map(reader.getIcon)));
	const snapshot = {...reader, getIcons};
	const {images, publish} = harness(snapshot);
	const revision = (await images.prepare(pack))!;
	const read = () => images.thumbnails(pack, [plate], revision, 64);
	getIcons.mockRejectedValueOnce(new Error("Offline"));
	expect(await read()).toEqual([null]);
	getIcons.mockImplementationOnce(async queries => {
		publish();
		return Promise.all(queries.map(reader.getIcon));
	});
	await expect(read()).rejects.toThrow("Export changed");
});

async function checkContract(reader: AssetSnapshot) {
	const {engine, create, images, open} = harness(reader);
	const report = await engine.doctor(1);
	expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
	expect(report).toMatchObject({usable: 8, unique: 7, creates: 7, exitCode: 0});
	expect(formatDoctor(report)).toContain("Asset Library • Usable 8");
	expect(report).not.toHaveProperty("exportedAt");
	expect(report.qualities).toEqual([]);
	expect(report.rows.map(row => row.id).sort()).toEqual([
		"iron-plate", "nauvis", "orbit", "plate-alias", "shared", "shared", "shared", "spidertron",
	]);
	expect(JSON.stringify(report)).not.toMatch(/private|catalog|iVBOR|"x":|"y":/);
	expect(await images.preview(pack)).toMatchObject({achievements: 1, research: 1});
	expect(decode((await images.icon(pack, plate.category, plate.id))!).width).toBe(64);
	expect(decode((await images.icon(pack, "achievement", "first-step"))!).width).toBe(128);
	expect(decode((await images.icon(pack, "technology", "mining-productivity"))!).width).toBe(128);
	const selection = report.rows.filter(row => row.category === "item").map(({id, category}) => ({category, id}));
	const thumbs = await engine.thumbnails(1, [plate, planet], report.revision!);
	expect(matches(IconThumbnailsRequest.Response.jsonSchema, thumbs)).toBe(true);
	const previews = thumbs.map(png => decode(png!));
	expect(previews.map(image => image.width)).toEqual([32, 32]);
	const grid = await engine.thumbnails({packId: pack.id}, [plate, planet], report.revision!, 64);
	expect(matches(IconThumbnailsRequest.Response.jsonSchema, grid)).toBe(true);
	expect(grid.map(png => decode(png!).width)).toEqual([64, 64]);
	expect(previews.map(image => image.data[31 * 32 * 4])).toEqual([40, 120]);
	const plan = await engine.plan("operator", 1, selection);
	expect(plan.revision).toBe(report.revision);
	expect(plan.creates).toBe(2);
	expect(plan.rows.filter(row => row.action === "reuse")).toHaveLength(1);
	expect(create).not.toHaveBeenCalled();
	expect(await readdir(directory)).toHaveLength(1);
	expect(open).toHaveBeenCalledOnce();
	await engine.apply("operator", plan.id);
	expect(create).toHaveBeenCalledTimes(2);
	expect(engine.lookup(1, plate)).toBeDefined();
	expect(engine.lookup(1, variant)).toEqual(engine.lookup(1, plate));
	expect(engine.lookup(1, plate)).toEqual(engine.lookup(1, {...plate, id: "plate-alias"}));
	expect(engine.lookup(1, planet)).toBeUndefined();
	const uploaded = PNG.sync.read(create.mock.calls[0][1]);
	expect(uploaded.width).toBe(128);
	expect(uploaded.data[127 * 128 * 4]).toBe(previews[0].data[31 * 32 * 4]);
	expect(uploaded.data[0]).toBe(previews[0].data[0]);
	expect((await engine.doctor(1)).counts?.unchanged).toBe(3);
	expect((await engine.plan("operator", 1, [plate])).creates).toBe(0);
	expect(create).toHaveBeenCalledTimes(2);
}

describe("public Asset Library snapshots", () => {
	it("borrows an effect slot once, only for artwork without a usable menu position", async () => {
		const sample = (name: string) => fixture.icons.find(icon => icon.name === name)!;
		const rail = {...sample("spidertron"), name: "elevated-rail", type: "elevated-straight-rail"};
		const remnants = {...rail, name: "rail-remnants", type: "rail-remnants"};
		const railBlast = {...rail, name: "rail-blast", type: "explosion"};
		const fountain = {...sample("orbit"), name: "fountain", category: "entity", type: "particle-source"};
		const spray = {...fountain, name: "spray", type: "explosion"};
		const water = {...sample("shared"), name: "water", type: "fluid", category: "fluid"};
		const splash = {...water, name: "water-splash", category: "entity", type: "explosion"};
		const blast = {...sample("nauvis"), name: "blast", category: "entity", type: "explosion"};
		const chest = sample("iron-plate");
		const burst = {...chest, name: "chest-explosion", category: "entity", type: "explosion"};
		const reader = replay([rail, remnants, railBlast, spray, fountain, water, splash, blast, burst, chest]);
		const group = (id: string, members: typeof fixture.icons) => ({
			id, icon: {type: "item-group" as const, name: id}, localeKey: id, subgroups: [{id, members}],
		});
		const getIconMenu = async () => ({unplaced: [], groups: [
			group("effects", [remnants, blast, splash, burst, spray, railBlast]),
			group("items", [chest]), group("fluids", [water]), group("decorations", [fountain]),
		]});
		const getIcon = vi.fn((query: IconQuery) => reader.getIcon(
			query.type === "item-group" ? {type: "item", name: "iron-plate"} : query,
		));
		const source = {...reader, getIconMenu, getIcon};
		const {engine, create, publish} = harness(source);
		const report = await engine.doctor({packId: pack.id});
		expect(report.rows.map(row => row.id).sort()).toEqual(["elevated-rail", "fountain", "iron-plate", "water"]);
		expect(report.layout?.groups.map(g => [g.id, g.rows])).toEqual([
			["effects", [["entity:elevated-rail"]]],
			["items", [["item:iron-plate"]]],
			["fluids", [["fluid:water"]]],
			["decorations", [["entity:fountain"]]],
		]);
		// A group with unavailable artwork cannot take a slot away from a working tab.
		publish({...source, getIcon: async query => (query.name === "effects" ? undefined : getIcon(query))});
		const partial = await engine.doctor({packId: pack.id});
		expect(partial.layout?.groups.map(g => g.id)).toEqual(["items", "fluids", "decorations"]);
		// An unavailable native tab leaves a fallback, even if it appeared earlier in the menu.
		publish({...source, getIcon: async query => (query.name === "decorations" ? undefined : getIcon(query))});
		const fallback = await engine.doctor({packId: pack.id});
		expect(fallback.layout?.groups[0].rows).toEqual([["entity:elevated-rail", "entity:fountain"]]);
		expect(create).not.toHaveBeenCalled();
	});

	it("puts ordered navigation in pack reports only and keeps it separate from the inventory", async () => {
		const reader = replay();
		const group = {type: "item-group", name: "custom-tab"} as const;
		const getIconMenu = vi.fn(async () => ({unplaced: [], groups: [{
			id: group.name, localeKey: "item-name.iron-plate", icon: group,
			subgroups: [
				{id: "planets", members: [{category: "space-location", type: "planet", name: "nauvis"}]},
				{id: "plates", members: [{category: "item", type: "tool", name: "iron-plate"},
					{category: "item", type: "item", name: "iron-plate"}]},
			],
		}]}));
		const getIcon = vi.fn((query: Parameters<typeof reader.getIcon>[0]) => reader.getIcon(
			query.type === "item-group" ? {type: "item", name: "iron-plate"} : query,
		));
		const snapshot = {...reader, getIcon, getIconMenu};
		const {engine, publish, create} = harness(snapshot);
		const target = {packId: pack.id};
		const [scan] = await engine.scan([target]);
		expect(getIconMenu).not.toHaveBeenCalled();
		const report = await engine.doctor(target);
		expect(report.layout).toEqual({packId: pack.id, revision: report.revision, groups: [{
			id: group.name, label: "Iron plate", png: expect.any(String),
			rows: [["space-location:nauvis"], ["item:iron-plate"]],
		}]});
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
		expect(report.rows).toEqual(scan.rows);
		expect(getIcon).toHaveBeenCalledWith(group);
		expect((await engine.doctor(target)).layout).toEqual(report.layout);
		expect(getIconMenu).toHaveBeenCalledOnce();
		expect(create).not.toHaveBeenCalled();
		publish(replay());
		expect(await engine.doctor(target)).not.toHaveProperty("layout");
	});

	it("keeps the list on unavailable menus and rejects a pack replacement during navigation reads", async () => {
		const getIconMenu = vi.fn().mockRejectedValueOnce(new Error("Unavailable"));
		const snapshot = {...replay(), getIconMenu};
		const {engine, publish} = harness(snapshot);
		const target = {packId: pack.id};
		const report = await engine.doctor(target);
		expect(report.rows).toHaveLength(8);
		expect(report).not.toHaveProperty("layout");
		getIconMenu.mockImplementationOnce(async () => { publish(replay()); return undefined; });
		await expect(engine.doctor(target)).rejects.toThrow(/changed/i);
	});

	it("matches every enhanced PNG and visual digest in the generated fixture", async () => {
		const reader = await (await AssetLibrary.openCatalog(await writeCatalog())).snapshot();
		const rows = await reader.getInventory([...new Set(fixture.icons.map(row => row.category))]);
		expect(rows).toHaveLength(fixture.icons.length);
		for (const {name, type, category, png} of fixture.icons) {
			const icon = await reader.getIcon({name, type});
			expect(await icon?.toPNG()).toEqual(Buffer.from(png, "base64"));
			expect(rows).toContainEqual({type, category, name, source: "enhanced", digest: pixelDigest(decode(png))});
		}
		reader.assertCurrent();
	});

	it("links entity and item aliases to a single slot and hides placeholders across types", async () => {
		const tile = fixture.icons[0];
		const entity = {...tile, category: "entity", type: "container", name: "steel-chest"};
		const hidden = [tile, entity].map(row => ({...row, name: "simple-entity-with-force"}));
		const {engine, create} = harness(replay([{...tile, name: entity.name}, entity, ...hidden]));
		const target = {packId: pack.id};
		const report = await engine.doctor(target);
		expect(report.rows.map(row => row.id)).toEqual(["steel-chest", "steel-chest"]);
		expect(report).toMatchObject({unique: 1, usable: 2, creates: 1});
		const itemRef = {category: "item", id: entity.name} as const;
		const entityRef = {category: "entity", id: entity.name} as const;
		await engine.apply("operator", (await engine.plan("operator", target, [itemRef])).id);
		const link = await engine.plan("operator", target, [entityRef]);
		expect(link.creates).toBe(0);
		await engine.apply("operator", link.id);
		expect(create).toHaveBeenCalledOnce();
		const refreshed = await engine.doctor(target);
		expect(refreshed.rows.map(row => row.removal?.entries)).toEqual([2, 2]);
		expect(engine.lookup(1, itemRef)).toBeDefined();
		expect(engine.lookup(1, entityRef)).toEqual(engine.lookup(1, itemRef));
	});

	it("keeps identically named signals and fluids distinct through upload and lookup", async () => {
		const reader = await (await AssetLibrary.openCatalog(await writeCatalog())).snapshot();
		const {engine, create} = harness(reader);
		const refs = [
			{category: "item", id: "shared"}, {category: "fluid", id: "shared"},
			{category: "virtual-signal", id: "shared"}, {category: "entity", id: "spidertron"},
		] as const;
		const report = await engine.doctor(1);
		expect(report.rows.filter(row => row.id === "shared")).toHaveLength(3);
		const plan = await engine.plan("operator", 1, [...refs]);
		expect(plan.creates).toBe(4);
		await engine.apply("operator", plan.id);
		expect(create).toHaveBeenCalledTimes(4);
		const emojis = refs.map(ref => engine.lookup(1, ref));
		expect(emojis.every(Boolean)).toBe(true);
		expect(new Set(emojis.map(emoji => emoji?.id)).size).toBe(4);
	});

	it("uses one public inventory across review, previews and sync", async () => {
		const reader = await (await AssetLibrary.openCatalog(await writeCatalog())).snapshot();
		const getInventory = vi.fn(reader.getInventory);
		const getIcon = vi.fn(reader.getIcon);
		await checkContract({...reader, getInventory, getIcon});
		expect(getInventory).toHaveBeenCalledOnce();
		expect(getIcon).toHaveBeenCalledWith({type: "item", name: plate.id, source: "enhanced"});
	});

	it("returns no artwork when the published fingerprint is stale", async () => {
		const scope = await writeCatalog();
		const {images, open} = harness();
		open.mockImplementation(async () => (await AssetLibrary.openCatalog({...scope, fingerprint: "0".repeat(64)}))
			.snapshot());
		expect(await images.catalog(pack)).toBeUndefined();
		expect(await images.icon(pack, plate.category, plate.id)).toBeUndefined();
		expect(open).toHaveBeenCalled();
	});

	it("keeps ambiguous names out of the selection when catalog types conflict", async () => {
		const iron = fixture.icons.find(row => row.name === plate.id && row.category === plate.category)!;
		const scope = await writeCatalog([...fixture.icons, {...iron, type: "tool"}]);
		const {images} = harness(await (await AssetLibrary.openCatalog(scope)).snapshot());
		expect(await images.icon(pack, "item", plate.id)).toBeUndefined();
		expect(await images.icon(pack, "item", "absent")).toBeUndefined();
		expect(decode((await images.icon(pack, "item", "plate-alias"))!).width).toBe(64);
	});
});

describe("Graphics inventory and operator approval", () => {
	it("uses the same pack during subscription failure and observes the next publication after recovery", async () => {
		const {provider, publish, listeners} = publishing();
		const scope = provider.forPack(pack.id);
		vi.spyOn(provider, "forPack").mockReturnValueOnce({
			...scope, onChange() { throw new Error("Provider unavailable"); },
		});
		const images = exportedIconLookup(directory, provider, vi.fn());
		expect(await images.icon(pack, "item", plate.id)).toBeUndefined();
		expect(images.revision(pack)).toBeUndefined();
		expect(await images.prepare(pack)).toMatch(/^graphics:/);
		expect(listeners.size).toBe(1);
		publish();
		expect(images.revision(pack)).toBeUndefined();
		expect(await images.icon(pack, "item", plate.id)).toBeUndefined();
		await images.close();
		expect(listeners.size).toBe(0);
	});

	it("keeps a Graphics-only source available to retry after a temporary read failure", async () => {
		const {images, open} = harness();
		const only = {...pack, exportManifest: undefined};
		open.mockRejectedValueOnce(new Error("temporarily unavailable"));
		expect(await images.catalog(only)).toBeUndefined();
		expect(images.revision(only)).toBeUndefined();
		expect(await images.prepare(only)).toMatch(/^graphics:/);
		expect((await images.catalog(only))?.revision).toMatch(/^graphics:/);
	});

	it("skips per-category lists when loading a snapshot", async () => {
		const reader = replay();
		await checkContract(reader);
		expect(reader.getInventory).toHaveBeenCalledOnce();
		expect(reader.listIcons).not.toHaveBeenCalled();
	});

	it("enumerates 412 aliases without requesting any pixels until selection", async () => {
		const reader = replay();
		const [first] = await reader.getInventory(["item"]);
		reader.getInventory.mockReset().mockResolvedValue(Array.from({length: 412}, (_, i) => ({
			...first, name: i ? `alias-${i}` : plate.id,
		})));
		const {images} = harness(reader);
		const only = {...pack, exportManifest: undefined};
		const catalog = await images.catalog(only);
		expect(catalog?.entries).toHaveLength(412);
		expect(new Set(catalog!.entries.map(entry => entry.digest))).toEqual(new Set([first.digest]));
		expect(reader.getInventory).toHaveBeenCalledOnce();
		expect(reader.getIcon).not.toHaveBeenCalled();
		const [selected] = await images.selection(only, [plate], catalog!.revision!);
		expect(selected.digest).toBe(first.digest);
		expect(reader.getIcon).toHaveBeenCalledExactlyOnceWith({type: "item", name: plate.id, source: "enhanced"});
	});

	it("discards a batch revoked during enumeration without substituting other artwork", async () => {
		const reader = replay();
		const {images, publish} = harness(reader);
		const rows = await reader.getInventory(["item"]);
		reader.getInventory.mockImplementationOnce(async () => {
			publish();
			return rows;
		});
		expect(await images.catalog(pack)).toBeUndefined();
		expect(await images.icon(pack, "item", plate.id)).toBeUndefined();
		expect(reader.getIcon).not.toHaveBeenCalled();
	});

	it("rejects duplicate or invalid batch records without binding them to a Graphics revision", async () => {
		const reader = replay();
		const [first] = await reader.getInventory(["item"]);
		const {images} = harness(reader);
		for (const extra of [{...first, type: "tool"}, {...first, digest: "bad"}, {...first, category: "__proto__"}]) {
			reader.getInventory.mockResolvedValueOnce([first, extra]);
			expect(await images.catalog(pack)).toBeUndefined();
		}
		expect((await images.catalog(pack))?.revision).toMatch(/^graphics:/);
	});

	it.each([
		{ref: plate, changed: "item"}, {ref: planet, changed: "planet"},
	])("blocks uploads if reviewed $changed pixels change", async ({ref, changed}) => {
		const reader = replay();
		const {engine, create} = harness(reader);
		const plan = await engine.plan("operator", 1, [ref]);
		expect(plan.creates).toBe(1);
		const original = replay();
		reader.getIcon.mockImplementation(query => original.getIcon(query.type === changed
			? {type: "item", name: "shared"} : query));
		expect(await engine.thumbnails(1, [ref], plan.revision)).toEqual([null]);
		await expect(engine.apply("operator", plan.id)).rejects.toThrow("Stale icon review");
		expect(create).not.toHaveBeenCalled();
	});

	it("reuses the existing emoji when switching to batches with different invisible RGB", async () => {
		const {engine, create, publish, open} = harness();
		await engine.apply("operator", (await engine.plan("operator", 1, [plate])).id);
		const original = engine.lookup(1, plate);
		expect(original).toBeDefined();
		const reader = replay();
		const asset = (await reader.getIcon({type: "item", name: plate.id}))!;
		const image = decode((await asset.toPNG()).toString("base64"));
		const offset = (3 * image.width + 3) * 4;
		expect(image.data[offset + 3]).toBe(0);
		image.data[offset] ^= 255;
		reader.getIcon.mockResolvedValue({...asset, toRGBA: async () => image.data});
		open.mockResolvedValueOnce(reader);
		publish(replay());
		expect((await engine.doctor(1)).counts?.unchanged).toBe(1);
		expect(engine.lookup(1, plate)).toEqual(original);
		expect((await engine.plan("operator", 1, [plate])).creates).toBe(0);
		expect(create).toHaveBeenCalledOnce();
	});

	it("reports no artwork on failed reads and retries the catalog before a review", async () => {
		const {engine, open, create} = harness();
		open.mockRejectedValueOnce(new Error("invalid sheet"));
		const missing = await engine.doctor(1);
		expect(missing.revision).toBeNull();
		expect(missing.usable).toBeNull();
		expect(formatDoctor(missing)).toContain("No catalog");
		const recovered = await engine.doctor(1);
		expect(recovered.revision).toMatch(/^graphics:/);
		expect(recovered.usable).toBe(8);
		expect(create).not.toHaveBeenCalled();
	});

	it("restricts previews to bounded, authorized prototype lookups against one revision", async () => {
		const {engine, session} = harness();
		const checkPermission = vi.fn();
		IconThumbnailsRequest.permission(checkedUser({checkPermission}));
		expect(checkPermission.mock.calls).toEqual([
			["core.controller.get_config"], ["core.instance.get_config"], ["chat_relay.channel.check"],
		]);
		expect(plugin.messages).toContain(IconThumbnailsRequest);
		const revision = (await engine.doctor(1)).revision!;
		const schema = IconThumbnailsRequest.jsonSchema;
		const query = new IconThumbnailsRequest(1, revision, [plate]);
		expect(matches(schema, query)).toBe(true);
		expect(IconThumbnailsRequest.fromJSON(JSON.parse(JSON.stringify(query)))).toEqual(query);
		expect(matches(schema, {...query, directory: "private"})).toBe(false);
		expect(matches(schema, {...query, revision: "unbound"})).toBe(false);
		expect(matches(schema, {...query, selection: [{...plate, png: "data"}]})).toBe(false);
		expect(matches(schema, {...query, selection: Array(THUMBNAIL_BATCH + 1).fill(plate)})).toBe(false);
		await engine.thumbnails(1, [plate], revision);
		expect(session.list).toHaveBeenCalledOnce();
		expect(session.create).not.toHaveBeenCalled();
	});

	it.each([1, {packId: pack.id}])("invalidates reviews and thumbnails for %j on republish", async target => {
		const {engine, create, publish} = harness();
		const plan = await engine.plan("operator", target, [plate]);
		publish(replay());
		await expect(engine.thumbnails(target, [plate], plan.revision)).rejects.toThrow("Export changed");
		await expect(engine.apply("operator", plan.id)).rejects.toThrow("Stale icon review");
		expect(create).not.toHaveBeenCalled();
		expect(await readdir(directory)).toHaveLength(1);
	});

	it("discards an inventory if the instance switches packs during catalog loading", async () => {
		const {engine, open, reassign, create} = harness();
		open.mockImplementationOnce(async () => { reassign(); return replay(); });
		await expect(engine.doctor(1)).rejects.toThrow("Export changed during check");
		expect(create).not.toHaveBeenCalled();
	});

	it("discards in-flight thumbnails when their instance switches packs", async () => {
		const {engine, reassign, create} = harness();
		const report = await engine.doctor(1);
		const request = engine.thumbnails(1, [plate], report.revision!);
		reassign();
		await expect(request).rejects.toThrow("Export changed");
		expect(create).not.toHaveBeenCalled();
	});

	it("stops between uploads if the catalog disappears, leaving no stale bindings", async () => {
		const {engine, create, publish} = harness();
		const plan = await engine.plan("operator", 1, [plate, planet]);
		const send = create.getMockImplementation()!;
		create.mockImplementationOnce(async (name, png) => {
			publish();
			return send(name, png);
		});
		await expect(engine.apply("operator", plan.id)).rejects.toThrow("Bot or export changed");
		expect(create).toHaveBeenCalledOnce();
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(engine.lookup(1, planet)).toBeUndefined();
	});

	it("revalidates identical pixels after a repack and withholds changed pixels under a catalog", async () => {
		const {engine, publish, create} = harness();
		await engine.apply("operator", (await engine.plan("operator", 1, [plate])).id);
		const original = engine.lookup(1, plate);
		expect(original).toBeDefined();
		publish(replay());
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect((await engine.doctor(1)).counts?.unchanged).toBe(1);
		expect(engine.lookup(1, plate)).toEqual(original);
		const changed = fixture.icons.map(row => {
			if (row.name !== plate.id) { return row; }
			const image = decode(row.png);
			image.data[0] += 1;
			return {...row, png: PNG.sync.write(image).toString("base64")};
		});
		publish(replay(changed));
		expect((await engine.doctor(1)).counts?.changed).toBe(1);
		expect(engine.lookup(1, plate)).toBeUndefined();
		publish();
		// Without a catalog there is no mismatch to report. Chat keeps the image the operator approved.
		expect((await engine.doctor(1)).counts).toBeNull();
		expect(engine.lookup(1, plate)).toEqual(original);
		publish(replay(changed));
		expect((await engine.doctor(1)).counts?.changed).toBe(1);
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(create).toHaveBeenCalledOnce();
	});
});
