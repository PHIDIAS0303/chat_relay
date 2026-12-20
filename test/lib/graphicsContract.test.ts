import {mkdtemp, readdir, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Check as matches} from "@sinclair/typebox/value";
import {openCatalog, openLegacy} from "@solarcloud7/graphics-catalog";
import {PNG} from "pngjs";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import fixture from "../fixtures/chat-relay-v1.json" with {type: "json"};
import type {ApplicationEmoji} from "../../discord/index.js";
import {IconThumbnailsRequest, plugin, THUMBNAIL_BATCH} from "../../index.js";
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import {type GraphicsReader} from "../../lib/graphics.js";
import {formatDoctor, IconDoctorRequest, IconReportSchema} from "../../lib/iconReport.js";
import {IconSync} from "../../lib/iconSync.js";
import {exportKey, pixelDigest} from "../../lib/iconTiles.js";
import {
	decode, pack, planet, plate, publishing, replay, snapshot, variant, writeCatalog, writeLegacy,
} from "./graphicsFixture.js";

let directory: string;
beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "chat-relay-contract-"));
	await writeLegacy(directory);
});
afterEach(async () => {
	await rm(directory, {recursive: true, force: true});
});

function harness(reader = replay(), scope = snapshot) {
	const control = publishing(reader, scope);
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
	const images = exportedIconLookup(directory, control.provider);
	let active = pack;
	const engine = new IconSync({
		directory, session: () => session, pack: () => active, mayManage: id => id === "operator",
		packById: id => (id === pack.id ? pack : undefined),
	}, images);
	return {...control, engine, images, create, session, reassign() { active = {...pack, id: 43}; }};
}

function batchReader() {
	const reader = replay();
	const rows = fixture.icons.map(({category, type, name, png}) => ({
		category, type, name, digest: pixelDigest(decode(png)),
	}));
	return {
		getIcon: vi.fn(reader.getIcon), listIcons: vi.fn(reader.listIcons),
		inventoryV1: vi.fn((categories: readonly string[]) => rows.filter(row => categories.includes(row.category))),
	};
}

async function checkContract(reader: GraphicsReader, scope = snapshot) {
	const {engine, create, images, openReader} = harness(reader, scope);
	const report = await engine.doctor(1);
	expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
	expect(report).toMatchObject({sheet: null, usable: 5, unique: 4, creates: 4, exitCode: 0});
	expect(formatDoctor(report)).toContain("Graphics • Usable 5");
	expect(formatDoctor({...report, exportedAt: "2026-01-01"})).toContain("Graphics · Clusterio export 2026-01-01");
	expect(report.qualities).toEqual([expect.objectContaining({id: "legendary", label: "Sample legendary"})]);
	expect(report.rows.map(row => row.id).sort()).toEqual(["iron-plate", "nauvis", "orbit", "plate-alias", "shared"]);
	expect(JSON.stringify(report)).not.toMatch(/private|catalog|iVBOR|"x":|"y":/);
	expect(await images.preview(pack)).toMatchObject({achievements: 1, research: 1});
	expect(decode((await images.icon(pack, plate.category, plate.id))!).width).toBe(64);
	expect(decode((await images.icon(pack, "achievement", "first-step"))!).width).toBe(128);
	expect(decode((await images.icon(pack, "technology", "mining-productivity"))!).width).toBe(128);
	const selection = report.rows.filter(row => row.category === "item").map(({id, category}) => ({category, id}));
	const thumbs = await engine.thumbnails(1, [plate, variant, planet], report.revision!);
	expect(matches(IconThumbnailsRequest.Response.jsonSchema, thumbs)).toBe(true);
	const previews = thumbs.map(png => decode(png!));
	expect(previews.map(image => image.width)).toEqual([32, 32, 32]);
	expect(previews.map(image => image.data[31 * 32 * 4])).toEqual([40, 70, 120]);
	const plan = await engine.plan("operator", 1, [...selection, variant]);
	expect(plan.revision).toBe(report.revision);
	expect(plan.creates).toBe(3);
	expect(plan.rows.filter(row => row.action === "reuse")).toHaveLength(1);
	expect(create).not.toHaveBeenCalled();
	expect(await readdir(directory)).toHaveLength(3);
	expect(openReader).toHaveBeenCalledOnce();
	await engine.apply("operator", plan.id);
	expect(create).toHaveBeenCalledTimes(3);
	const id = engine.lookup(1, variant)?.id;
	expect(id).toBeDefined();
	expect(engine.lookup(1, plate)).toEqual(engine.lookup(1, {...plate, id: "plate-alias"}));
	expect(engine.lookup(1, planet)).toBeUndefined();
	const composite = PNG.sync.read(create.mock.calls[2][1]);
	expect(composite.width).toBe(128);
	expect(composite.data[127 * 128 * 4]).toBe(previews[1].data[31 * 32 * 4]);
	expect(composite.data[0]).toBe(previews[1].data[0]);
	expect((await engine.doctor(1)).counts?.unchanged).toBe(4);
	expect((await engine.plan("operator", 1, [variant])).creates).toBe(0);
	expect(create).toHaveBeenCalledTimes(3);
}

describe("published Graphics catalog", () => {
	it("uses one inventory and raw pixels through review, previews and sync", async () => {
		const scope = await writeCatalog();
		const reader = await openCatalog(scope.directory, scope);
		const batch = vi.spyOn(reader, "inventoryV1");
		const pixels = vi.spyOn(reader, "getPixels");
		const png = vi.spyOn(reader, "getIcon");
		await checkContract(reader, scope);
		expect(batch).toHaveBeenCalledOnce();
		expect(pixels).toHaveBeenCalledWith("item", plate.id);
		expect(png).not.toHaveBeenCalled();
	});

	it("gets the same results when only PNGs and names are available", async () => {
		const scope = await writeCatalog();
		const reader = await openCatalog(scope.directory, scope);
		const getIcon = vi.fn(reader.getIcon.bind(reader));
		await checkContract({listIcons: reader.listIcons.bind(reader), getIcon}, scope);
		expect(getIcon).toHaveBeenCalledWith("item", plate.id);
	});

	it("matches the reader's legacy crops and digests without the controller plugin", async () => {
		const reader = openLegacy(fixture.legacy.metadata, Buffer.from(fixture.legacy.png, "base64"), {tolerant: true});
		const images = exportedIconLookup(directory);
		const catalog = await images.catalog(pack);
		expect(catalog?.revision).toBe(exportKey(pack));
		expect(catalog?.entries).toHaveLength(3);
		for (const {ref, digest} of catalog!.entries) {
			const expected = reader.getCategoryIcon(ref.category, ref.id)!;
			const icon = decode((await images.icon(pack, ref.category, ref.id))!);
			expect(icon.data).toEqual(PNG.sync.read(expected.png).data);
			expect(reader.inventoryV1([ref.category])).toContainEqual(expect.objectContaining({name: ref.id, digest}));
		}
	});

	it("uses only the ordinary export when the published fingerprint is stale", async () => {
		const scope = await writeCatalog();
		const {images, openReader} = harness(replay(), {...scope, fingerprint: "0".repeat(64)});
		openReader.mockImplementation(request => openCatalog(scope.directory, request));
		expect((await images.catalog(pack))?.revision).toBe(exportKey(pack));
		expect(decode((await images.icon(pack, plate.category, plate.id))!).width).toBe(32);
		expect(openReader).toHaveBeenCalled();
	});

	it("skips missing and ambiguous names while retaining unambiguous art and the same pack's fallback", async () => {
		const iron = fixture.icons.find(row => row.name === plate.id && row.category === plate.category)!;
		const scope = await writeCatalog([...fixture.icons, {...iron, type: "tool"}]);
		const {images} = harness(await openCatalog(scope.directory, scope), scope);
		const only = {...pack, exportManifest: undefined};
		expect(await images.icon(only, "item", plate.id)).toBeUndefined();
		expect(await images.icon(only, "item", "absent")).toBeUndefined();
		expect(decode((await images.icon(pack, "item", plate.id))!).width).toBe(32);
		expect(decode((await images.icon(pack, "item", "plate-alias"))!).width).toBe(64);
	});
});

describe("Graphics inventory and operator approval", () => {
	it("keeps a Graphics-only source available to retry after a temporary read failure", async () => {
		const {images, openReader} = harness();
		const only = {...pack, exportManifest: undefined};
		openReader.mockRejectedValueOnce(new Error("temporarily unavailable"));
		expect(await images.catalog(only)).toBeUndefined();
		expect(images.revision(only)).toBeUndefined();
		expect(images.hasExport(only)).toBe(true);
		expect((await images.catalog(only))?.revision).toMatch(/^graphics:/);
	});

	it("uses one inventory across previews, review and sync with the same results as older readers", async () => {
		const reader = batchReader();
		await checkContract(reader);
		expect(reader.inventoryV1).toHaveBeenCalledOnce();
		expect(reader.listIcons).not.toHaveBeenCalled();
	});

	it("enumerates 412 aliases without requesting any pixels until selection", async () => {
		const reader = batchReader();
		const [first] = reader.inventoryV1(["item"]);
		reader.inventoryV1.mockReset().mockReturnValue(Array.from({length: 412}, (_, i) => ({
			...first, name: i ? `alias-${i}` : plate.id,
		})));
		const {images} = harness(reader);
		const only = {...pack, exportManifest: undefined};
		const catalog = await images.catalog(only);
		expect(catalog?.entries).toHaveLength(412);
		expect(new Set(catalog!.entries.map(entry => entry.digest))).toEqual(new Set([first.digest]));
		expect(reader.inventoryV1).toHaveBeenCalledOnce();
		expect(reader.getIcon).not.toHaveBeenCalled();
		const [selected] = await images.selection(only, [plate], catalog!.revision!);
		expect(selected.digest).toBe(first.digest);
		expect(reader.getIcon).toHaveBeenCalledExactlyOnceWith("item", plate.id);
	});

	it("discards a batch revoked during enumeration and retains the ordinary export", async () => {
		const reader = batchReader();
		const {images, current} = harness(reader);
		const rows = reader.inventoryV1(["item"]);
		reader.inventoryV1.mockImplementationOnce(() => {
			current.clear();
			return rows;
		});
		expect((await images.catalog(pack))?.revision).toBe(exportKey(pack));
		expect(decode((await images.icon(pack, "item", plate.id))!).width).toBe(32);
		expect(reader.getIcon).not.toHaveBeenCalled();
	});

	it("rejects duplicate or invalid batch records without binding them to a Graphics revision", async () => {
		const reader = batchReader();
		const [first] = reader.inventoryV1(["item"]);
		const {images} = harness(reader);
		for (const extra of [{...first, type: "tool"}, {...first, digest: "bad"}, {...first, category: "__proto__"}]) {
			reader.inventoryV1.mockReturnValueOnce([first, extra]);
			expect((await images.catalog(pack))?.revision).toBe(exportKey(pack));
		}
		expect((await images.catalog(pack))?.revision).toMatch(/^graphics:/);
	});

	it.each([
		{ref: plate, changed: "item"}, {ref: variant, changed: "quality"},
	])("blocks uploads if reviewed $changed pixels change", async ({ref, changed}) => {
		const reader = batchReader();
		const {engine, create} = harness(reader);
		const plan = await engine.plan("operator", 1, [ref]);
		expect(plan.creates).toBe(1);
		const original = replay();
		reader.getIcon.mockImplementation((type, name) => (type === changed
			? original.getIcon("item", "shared") : original.getIcon(type, name)));
		expect(await engine.thumbnails(1, [ref], plan.revision)).toEqual([null]);
		await expect(engine.apply("operator", plan.id)).rejects.toThrow("Stale icon review");
		expect(create).not.toHaveBeenCalled();
	});

	it("reuses the existing emoji when switching to batches with different invisible RGB", async () => {
		const {engine, create, publish, openReader} = harness();
		await engine.apply("operator", (await engine.plan("operator", 1, [plate])).id);
		const original = engine.lookup(1, plate);
		expect(original).toBeDefined();
		const reader = batchReader();
		const image = PNG.sync.read(reader.getIcon("item", plate.id)!.png);
		const offset = (3 * image.width + 3) * 4;
		expect(image.data[offset + 3]).toBe(0);
		image.data[offset] ^= 255;
		reader.getIcon.mockReturnValue({width: image.width, height: image.height, png: PNG.sync.write(image)});
		openReader.mockResolvedValueOnce(reader);
		publish({...snapshot, fingerprint: "d".repeat(64)});
		expect((await engine.doctor(1)).counts?.unchanged).toBe(1);
		expect(engine.lookup(1, plate)).toEqual(original);
		expect((await engine.plan("operator", 1, [plate])).creates).toBe(0);
		expect(create).toHaveBeenCalledOnce();
	});

	it("falls back on an unreadable catalog without approving ordinary artwork as Graphics", async () => {
		const {engine, openReader, create} = harness();
		openReader.mockRejectedValueOnce(new Error("invalid sheet"));
		const legacy = await engine.doctor(1);
		expect(legacy.sheet).toBe(pack.exportManifest!.assets.spritesheet);
		expect(legacy.usable).toBe(2);
		expect(formatDoctor(legacy)).not.toContain("Graphics");
		await expect(engine.plan("operator", 1, [plate])).rejects.toThrow("Export changed");
		const recovered = await engine.doctor(1);
		expect(recovered.revision).not.toBe(legacy.revision);
		expect(recovered.usable).toBe(5);
		expect(create).not.toHaveBeenCalled();
	});

	it("restricts previews to bounded, authorized prototype lookups against one revision", async () => {
		const {engine, session} = harness();
		const checkPermission = vi.fn();
		IconThumbnailsRequest.permission({checkPermission} as Parameters<typeof IconDoctorRequest.permission>[0]);
		expect(checkPermission.mock.calls).toEqual([
			["core.controller.get_config"], ["core.instance.get_config"], ["chat_relay.channel.check"],
		]);
		expect(plugin.messages).toContain(IconThumbnailsRequest);
		const revision = (await engine.doctor(1)).revision!;
		const schema = IconThumbnailsRequest.jsonSchema;
		const query = new IconThumbnailsRequest(1, revision, [variant]);
		expect(matches(schema, query)).toBe(true);
		expect(IconThumbnailsRequest.fromJSON(JSON.parse(JSON.stringify(query)))).toEqual(query);
		expect(matches(schema, {...query, directory: "private"})).toBe(false);
		expect(matches(schema, {...query, revision: "unbound"})).toBe(false);
		expect(matches(schema, {...query, selection: [{...plate, png: "data"}]})).toBe(false);
		expect(matches(schema, {...query, selection: Array(THUMBNAIL_BATCH + 1).fill(plate)})).toBe(false);
		await engine.thumbnails(1, [variant], revision);
		expect(session.list).toHaveBeenCalledOnce();
		expect(session.create).not.toHaveBeenCalled();
	});

	it.each([1, {packId: pack.id}])("invalidates reviews and thumbnails for %j on republish", async target => {
		const {engine, create, publish} = harness();
		const plan = await engine.plan("operator", target, [plate]);
		publish({...snapshot, fingerprint: "f".repeat(64)});
		await expect(engine.thumbnails(target, [plate], plan.revision)).rejects.toThrow("Export changed");
		await expect(engine.apply("operator", plan.id)).rejects.toThrow("Stale icon review");
		expect(create).not.toHaveBeenCalled();
		expect(await readdir(directory)).toHaveLength(3);
	});

	it("discards an inventory if the instance switches packs during catalog loading", async () => {
		const {engine, openReader, reassign, create} = harness();
		openReader.mockImplementationOnce(async () => { reassign(); return replay(); });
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
		const {engine, create, current} = harness();
		const plan = await engine.plan("operator", 1, [plate, planet]);
		const send = create.getMockImplementation()!;
		create.mockImplementationOnce(async (name, png) => {
			current.clear();
			return send(name, png);
		});
		await expect(engine.apply("operator", plan.id)).rejects.toThrow("Bot or export changed");
		expect(create).toHaveBeenCalledOnce();
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(engine.lookup(1, planet)).toBeUndefined();
	});

	it("revalidates identical pixels after a repack and never silently rebinds changed pixels", async () => {
		const {engine, publish, openReader, create, current} = harness();
		await engine.apply("operator", (await engine.plan("operator", 1, [plate])).id);
		const original = engine.lookup(1, plate);
		expect(original).toBeDefined();
		publish({...snapshot, fingerprint: "a".repeat(64)});
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect((await engine.doctor(1)).counts?.unchanged).toBe(1);
		expect(engine.lookup(1, plate)).toEqual(original);
		openReader.mockResolvedValueOnce({...replay(), getPixels(type, name) {
			const icon = PNG.sync.read(replay().getIcon(type, name)!.png);
			icon.data[0] += 1;
			return icon;
		}});
		publish({...snapshot, fingerprint: "b".repeat(64)});
		expect((await engine.doctor(1)).counts?.changed).toBe(1);
		expect(engine.lookup(1, plate)).toBeUndefined();
		current.clear();
		expect((await engine.doctor(1)).counts?.changed).toBe(1);
		expect(create).toHaveBeenCalledOnce();
	});
});
