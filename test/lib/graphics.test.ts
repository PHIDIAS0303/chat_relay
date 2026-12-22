import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PNG} from "pngjs";
import {AssetLibrary, type AssetSnapshot} from "@solarcloud7/clusterio-asset-library";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import fixture from "../fixtures/chat-relay-v1.json" with {type: "json"};
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import {connectGraphics} from "../../lib/graphics.js";
import {exportKey, pixelDigest, readTile, thumbnail, uploadPng} from "../../lib/iconTiles.js";
import {watchIcons} from "../../lib/iconWatcher.js";
import {decode, pack, plate, publishing, replay, variant, writeLegacy} from "./graphicsFixture.js";

let directory: string;
beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "chat-relay-graphics-"));
	await writeLegacy(directory);
});
afterEach(async () => {
	vi.useRealTimers();
	await rm(directory, {recursive: true, force: true});
});

describe("optional Graphics controller", () => {
	it("keeps the controller running if both reader connections fail, without trusting unchecked files", async () => {
		const connect = vi.spyOn(AssetLibrary, "connect").mockRejectedValue(new Error("unavailable"));
		try {
			const warn = vi.fn();
			const connection = await connectGraphics({controller: {}, logger: {warn}} as never);
			expect(connect).toHaveBeenCalledTimes(2);
			expect(warn).toHaveBeenCalledOnce();
			const images = exportedIconLookup(directory, connection);
			expect((await images.available([pack]))(pack)).toBe(false);
			expect(await images.prepare(pack)).toBeUndefined();
			expect(await images.preview(pack)).toEqual({achievements: 0, research: 0});
			expect(await images.catalog(pack)).toBeUndefined();
			await images.close();
		} finally {
			connect.mockRestore();
		}
	});

	it("tracks artwork for manual reads without scheduling Discord checks when reconciliation is off", async () => {
		vi.useFakeTimers();
		const {provider, publish, listeners} = publishing();
		const images = exportedIconLookup(directory, provider);
		const scan = vi.fn(async () => {});
		const watcher = watchIcons(scan, vi.fn(), new AbortController().signal, false);
		images.onChange(watcher.changed);
		watcher.connected();
		expect(listeners.size).toBe(0);
		expect(await images.prepare(pack)).toMatch(/^graphics:/);
		publish();
		expect(images.revision(pack)).toBeUndefined();
		await vi.advanceTimersByTimeAsync(500_000);
		expect(scan).not.toHaveBeenCalled();
		expect(await images.prepare(pack)).toBe(exportKey(pack));
		await images.close();
		expect(listeners.size).toBe(0);
	});

	it.each(["disabled", "missing", "broken"])("starts with the %s provider", async state => {
		const plugins = {
			checkEnabled: () => state !== "disabled",
			waitFor: vi.fn(async () => {
				if (state === "broken") { throw new Error("offline"); }
				return undefined;
			}),
		};
		const controller = {modPacks: new Map([[pack.id, {...pack, exportManifest: undefined}]])};
		const connection = await connectGraphics({plugins, controller} as never);
		expect(plugins.waitFor).toHaveBeenCalledTimes(state === "disabled" ? 0 : 1);
		const snapshot = await connection!.forPack(pack.id).snapshot();
		expect(await snapshot.getInventory(["item"])).toEqual([]);
		await connection!.close();
		expect(() => snapshot.assertCurrent()).toThrow();
	});

	it("coalesces publications into a scan and unsubscribes on shutdown", async () => {
		vi.useFakeTimers();
		const {provider, publish, listeners} = publishing();
		const images = exportedIconLookup(directory, provider);
		const read = vi.fn(async () => { await images.preview(pack); });
		const stop = new AbortController();
		const warn = vi.fn();
		const watcher = watchIcons(read, warn, stop.signal);
		images.onChange(watcher.changed);
		publish();
		await images.preview(pack);
		expect(images.revision(pack)).toBe(exportKey(pack));
		publish(replay());
		publish(replay());
		await vi.advanceTimersByTimeAsync(2000);
		expect(read).toHaveBeenCalledOnce();
		await read.mock.results[0].value;
		expect(images.revision(pack)).toMatch(/^graphics:/);
		stop.abort();
		await images.close();
		expect(listeners.size).toBe(0);
		expect(provider.close).toHaveBeenCalledOnce();
		expect(warn).not.toHaveBeenCalled();
	});

	it("preserves verified ordinary pixels and locale when enhanced inventory is unavailable", async () => {
		const {provider, publish} = publishing();
		publish();
		const images = exportedIconLookup(directory, provider);
		const ordinary = await exportedIconLookup(directory).icon(pack, "item", plate.id);
		expect(await images.icon(pack, "item", plate.id)).toBe(ordinary);
		expect(images.revision(pack)).toBe(exportKey(pack));
		expect((await images.itemNames(pack))?.size).toBeGreaterThan(0);
		expect(await images.icon({...pack, id: 43, exportManifest: undefined}, "item", plate.id)).toBeUndefined();
		expect(await images.icon({...pack, isDeleted: true}, "item", plate.id)).toBeUndefined();
		publish(replay());
		expect(decode((await images.icon(pack, "item", plate.id))!).width).toBe(64);
	});

	it("never bypasses integrity checks on a broken standard fallback", async () => {
		const {provider, publish} = publishing();
		publish();
		const images = exportedIconLookup(directory, provider);
		await writeFile(join(directory, pack.exportManifest!.assets.metadata), JSON.stringify({item: []}));
		expect(await images.catalog(pack)).toBeUndefined();
		await writeLegacy(directory);
		expect((await images.catalog(pack))?.revision).toBe(exportKey(pack));
	});

	it("selects enhanced-only packs before opening any instances", async () => {
		const {provider, open} = publishing();
		const only = {...pack, exportManifest: undefined};
		const images = exportedIconLookup(directory, provider);
		const available = await images.available([only, {...only, id: 43}]);
		expect(available(only)).toBe(true);
		expect(available({...only, id: 43})).toBe(false);
		expect(await images.preview(only)).toMatchObject({achievements: 1, research: 1});
		expect(decode((await images.icon(only, "space-location", "nauvis"))!).width).toBe(128);
		expect(open).toHaveBeenCalledOnce();
	});

	it("reads only requested pixels and discards late artwork on reassignment", async () => {
		const reader = replay();
		const {provider, open} = publishing(reader);
		const pending = Promise.withResolvers<AssetSnapshot>();
		open.mockReturnValueOnce(pending.promise);
		const images = exportedIconLookup(directory, provider);
		let assigned = pack;
		const result = images.icon(() => assigned, "achievement", "first-step");
		assigned = {...pack, id: 43};
		pending.resolve(reader);
		expect(await result).toBeUndefined();
		expect(await images.icon(pack, "achievement", "first-step")).toBeDefined();
		expect(reader.getIcon).toHaveBeenCalledOnce();
	});

	it("rejects malformed pixel buffers without hiding good entries", async () => {
		const reader = replay();
		const asset = (await reader.getIcon({type: "item", name: plate.id}))!;
		const images = exportedIconLookup(directory, publishing(reader).provider);
		for (const invalid of [{width: 256}, {height: 0}, {toRGBA: async () => Buffer.alloc(1)}]) {
			reader.getIcon.mockResolvedValueOnce({...asset, ...invalid});
			expect(await images.icon(pack, "item", plate.id)).toBeUndefined();
		}
		expect(await images.icon(pack, "item", "plate-alias")).toBeDefined();
	});

	it("discards an already selected image revoked during RGBA conversion", async () => {
		const reader = replay();
		const {provider, publish} = publishing(reader);
		const images = exportedIconLookup(directory, provider);
		const asset = (await reader.getIcon({type: "item", name: plate.id}))!;
		reader.getIcon.mockResolvedValueOnce({...asset, toRGBA: async () => {
			publish();
			return asset.toRGBA();
		}});
		expect(await images.icon(pack, "item", plate.id)).toBeUndefined();
		expect(decode((await images.icon(pack, "item", plate.id))!).width).toBe(32);
	});

	it("reopens an identical publication instead of caching a stale response", async () => {
		const {provider, publish, open} = publishing();
		const first = Promise.withResolvers<AssetSnapshot>();
		open.mockReturnValueOnce(first.promise);
		const images = exportedIconLookup(directory, provider);
		const pending = images.icon(pack, "item", plate.id);
		publish();
		publish(replay());
		const latest = await images.icon(pack, "item", plate.id);
		first.resolve(replay([]));
		expect(await pending).toBe(latest);
		expect(latest).toBeDefined();
		expect(open).toHaveBeenCalledTimes(2);
	});
});

describe("Discord tile preparation", () => {
	it("accepts encoded tiles from the existing emoji tools, including the old 32px quality overlay", async () => {
		const assets = await exportedIconLookup(directory).itemAssets(pack);
		const base = (await assets.icon("item", plate.id))!;
		const badge = (await assets.icon("quality", "legendary"))!;
		expect(readTile(plate, base).digest).toBe(pixelDigest(decode(base)));
		// Existing bindings use the 32px compositor's digest from the ordinary Clusterio export.
		const legacy = "26cbeabf6b4ad631f8d520b2b532337b189507735c7b39a29441df37d16b1a86";
		expect(readTile(variant, base, badge).digest).toBe(legacy);
		expect(readTile(variant, decode(base), decode(badge)).digest).toBe(legacy);
		expect(() => readTile(plate, "not an icon")).toThrow("Invalid export tile");
	});

	it.each([32, 56, 64, 128])("preserves the four corners and alpha of %ipx artwork", size => {
		const tile = decode(fixture.icons.find(icon => icon.width === size)!.png);
		const original = Buffer.from(tile.data);
		const uploaded = PNG.sync.read(uploadPng(tile));
		expect([uploaded.width, uploaded.height]).toEqual([128, 128]);
		const corners = ({data, width}: PNG) => [0, width - 1, width * (width - 1), width ** 2 - 1]
			.map(index => data.readUInt32BE(index * 4));
		expect(corners(uploaded)).toEqual(corners(tile));
		const badge = decode(fixture.icons.find(icon => icon.category === "quality")!.png);
		const composite = readTile(variant, tile, badge).image!;
		const [tl, tr, , br] = corners(tile);
		expect(corners(composite)).toEqual([tl, tr, corners(badge)[2], br]);
		// At 128px the first 4×4 preview sample includes the fixture's transparent pixel at (3,3).
		const topLeft = size === 128 ? tl - 16 : tl;
		expect(corners(decode(thumbnail(composite)))).toEqual([topLeft, tr, corners(badge)[2], br]);
		expect(tile.data.equals(original)).toBe(true);
	});

	it("ignores invisible RGB without mutating shared bytes and hashes the real width and height", () => {
		const tile = new PNG({width: 56, height: 56, fill: true});
		tile.data[0] = 99;
		const digest = pixelDigest(tile);
		expect(tile.data[0]).toBe(99);
		tile.data[0] = 0;
		expect(pixelDigest(tile)).toBe(digest);
		const other = new PNG({width: 28, height: 112, fill: true});
		expect(pixelDigest(other)).not.toBe(digest);
	});
});
