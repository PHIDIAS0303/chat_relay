import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PNG} from "pngjs";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import fixture from "../fixtures/chat-relay-v1.json" with {type: "json"};
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import {optionalGraphics, watchGraphics, type GraphicsReader} from "../../lib/graphics.js";
import {previewPack, SAMPLE_ACHIEVEMENT_ID, SAMPLE_TECHNOLOGY_ID} from "../../lib/iconPack.js";
import {exportKey, pixelDigest, readTile, thumbnail, uploadPng} from "../../lib/iconTiles.js";
import {watchIcons} from "../../lib/iconWatcher.js";
import {decode, pack, plate, publishing, replay, snapshot, variant, writeLegacy} from "./graphicsFixture.js";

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
	it("skips the provider subscription as well as periodic scans when reconciliation is off", () => {
		const {provider, listeners} = publishing();
		const warn = vi.fn();
		const stop = new AbortController();
		const watcher = watchIcons(vi.fn(), warn, stop.signal, false);
		watchGraphics(provider, watcher.changed, watcher.signal, warn);
		expect(listeners.size).toBe(0);
		expect(warn).not.toHaveBeenCalled();
		stop.abort();
	});

	it("only waits for enabled plugins and keeps startup independent of registration failures", async () => {
		const {provider} = publishing();
		let api: unknown = provider;
		const registry = {
			checkEnabled: vi.fn(() => false), checkInstalled: () => false,
			async waitFor<T>(name: string) {
				expect(name).toBe("graphics");
				if (api instanceof Error) { throw api; }
				return api as T;
			},
		};
		const waitFor = vi.spyOn(registry, "waitFor");
		const warn = vi.fn();
		expect(await optionalGraphics(registry, warn)).toBeUndefined();
		expect(waitFor).not.toHaveBeenCalled();
		expect(warn).not.toHaveBeenCalled();
		registry.checkEnabled.mockReturnValue(true);
		expect(await optionalGraphics(registry, warn)).toBe(provider);
		api = {catalog: provider.catalog, openReader: provider.openReader};
		const pollingOnly = await optionalGraphics(registry, warn);
		expect(pollingOnly).toBe(api);
		watchGraphics(pollingOnly, vi.fn(), new AbortController().signal, warn);
		expect(warn).not.toHaveBeenCalled();
		for (api of [undefined, {catalog: provider.catalog}, new Error("private detail")]) {
			expect(await optionalGraphics(registry, warn)).toBeUndefined();
		}
		expect(warn).toHaveBeenCalledTimes(3);
		expect(JSON.stringify(warn.mock.calls)).not.toContain("private detail");
	});

	it("coalesces publications into a scan, including after late readiness, and unsubscribes on shutdown", async () => {
		vi.useFakeTimers();
		const {provider, current, publish, listeners} = publishing();
		current.clear();
		const images = exportedIconLookup(directory, provider);
		const read = vi.fn(async () => { await images.preview(pack); });
		const stop = new AbortController();
		const warn = vi.fn();
		const watcher = watchIcons(read, warn, stop.signal);
		watchGraphics(provider, watcher.changed, stop.signal, warn);
		expect(images.revision(pack)).toBe(exportKey(pack));
		publish(snapshot);
		publish(snapshot);
		await vi.advanceTimersByTimeAsync(2000);
		expect(read).toHaveBeenCalledOnce();
		expect(images.revision(pack)).not.toBe(exportKey(pack));
		stop.abort();
		expect(listeners.size).toBe(0);
		expect(warn).not.toHaveBeenCalled();
	});

	it("keeps the regular scan available when the optional notification hook fails", async () => {
		const {provider} = publishing();
		const warn = vi.fn();
		const stop = new AbortController();
		provider.onCatalogPublished = () => { throw new Error("private detail"); };
		watchGraphics(provider, vi.fn(), stop.signal, warn);
		expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("periodic inventory checks"));
		expect(await exportedIconLookup(directory, provider).icon(pack, "item", plate.id)).toBeDefined();
		stop.abort();
	});

	it("preserves legacy pixels, locale and revision with missing, broken and partial providers", async () => {
		const {provider, current, openReader} = publishing();
		const images = exportedIconLookup(directory, provider);
		const original = exportedIconLookup(directory);
		const ordinary = await original.icon(pack, "item", plate.id);
		expect(decode(ordinary!).width).toBe(32);
		expect(pixelDigest(decode(ordinary!))).toBe("69fdb556dff494d00e8f2e268477bff9c45f0ae48713ec336d9e365aa5b18864");
		const invalid = [undefined, {...snapshot, packId: 43}, {...snapshot, fingerprint: ""}];
		for (const value of invalid) {
			if (value) { current.set(pack.id, value); } else { current.clear(); }
			expect(images.revision(pack)).toBe(original.revision(pack));
			expect(await images.icon(pack, "item", plate.id)).toBe(ordinary);
		}
		expect(openReader).not.toHaveBeenCalled();
		current.set(pack.id, snapshot);
		openReader.mockRejectedValueOnce(new Error("corrupt catalog"));
		expect(await images.icon(pack, "item", plate.id)).toBe(ordinary);
		openReader.mockResolvedValueOnce(replay(fixture.icons.filter(row => row.name !== plate.id)));
		const assets = await images.itemAssets(pack);
		expect(assets.icon("item", plate.id)).toBe(ordinary);
		expect(decode(assets.icon("space-location", "nauvis")!).width).toBe(128);
		expect(assets.names.get("item-name.iron-plate")).toBe("Sample iron-plate");
		expect(await images.icon({...pack, id: 43, exportManifest: undefined}, "item", plate.id)).toBeUndefined();
		expect(await images.icon({...pack, isDeleted: true}, "item", plate.id)).toBeUndefined();
		expect(openReader).toHaveBeenCalledTimes(2);
	});

	it("uses enhancements without an ordinary sheet, including live research and achievement samples", async () => {
		const reader = replay(fixture.icons.map(icon => {
			if (icon.category === "achievement") { return {...icon, name: SAMPLE_ACHIEVEMENT_ID}; }
			if (icon.category === "technology") { return {...icon, name: SAMPLE_TECHNOLOGY_ID}; }
			return icon;
		}));
		const {provider, openReader} = publishing(reader);
		const images = exportedIconLookup(directory, provider);
		const only = {...pack, exportManifest: undefined};
		expect(previewPack(only, [pack], candidate => Boolean(images.revision(candidate)))).toBe(only);
		const [preview, planet, shared] = await Promise.all([
			images.preview(only), images.icon(only, "space-location", "nauvis"), images.icon(only, "item", "shared"),
		]);
		expect(preview).toMatchObject({research: 1, achievements: 1});
		expect(decode(preview.achievementIcon!).width).toBe(128);
		expect(decode(preview.researchIcon!).width).toBe(128);
		expect(decode(planet!).width).toBe(128);
		expect(decode(shared!).width).toBe(56);
		expect(decode(shared!).data[0]).toBe(50);
		expect(openReader).toHaveBeenCalledOnce();
		expect(openReader).toHaveBeenCalledWith(snapshot);
	});

	it("rejects malformed or ambiguous images without hiding good icons or reading provider paths", async () => {
		const icons = [
			...fixture.icons, {...fixture.icons[0], type: "tool"},
			{...fixture.icons[0], name: "oversize", width: 9999, height: 9999},
			{...fixture.icons[0], name: "mismatch", width: 32, height: 32},
			{...fixture.icons[0], name: "bad", png: "invalid"},
		];
		const {provider} = publishing(replay(icons));
		const images = exportedIconLookup(directory, provider);
		expect(decode((await images.icon(pack, "item", plate.id))!).width).toBe(32);
		expect(decode((await images.icon(pack, "item", "plate-alias"))!).width).toBe(64);
		for (const id of ["oversize", "mismatch", "bad"]) {
			expect(await images.icon(pack, "item", id)).toBeUndefined();
		}
	});

	it("reads only the requested pixels and discards artwork after instance reassignment", async () => {
		const pending = Promise.withResolvers<GraphicsReader>();
		const {provider, openReader} = publishing();
		const images = exportedIconLookup(directory, provider);
		const reader = replay();
		const read = vi.spyOn(reader, "getIcon");
		openReader.mockReturnValueOnce(pending.promise);
		let assigned = pack;
		const result = images.icon(() => assigned, "achievement", "first-step");
		assigned = {...pack, id: 43};
		pending.resolve(reader);
		expect(await result).toBeUndefined();
		expect(read).not.toHaveBeenCalled();
		assigned = pack;
		expect(await images.icon(() => assigned, "achievement", "first-step")).toBeDefined();
		expect(read).toHaveBeenCalledExactlyOnceWith("achievement", "first-step");
	});

	it("does not reuse a revoked reader if the same catalog is restored", async () => {
		const {provider, openReader, publish, current} = publishing();
		const images = exportedIconLookup(directory, provider);
		const first = await images.icon(pack, "space-location", "orbit");
		current.clear();
		expect(await images.icon(pack, "space-location", "orbit")).toBeUndefined();
		publish({...snapshot});
		expect(await images.icon(pack, "space-location", "orbit")).toBe(first);
		expect(openReader).toHaveBeenCalledTimes(2);
	});

	it("reopens an identical publication when the old reader was revoked during its first open", async () => {
		const {provider, openReader, publish, current} = publishing();
		openReader.mockImplementationOnce(async () => {
			current.clear();
			publish({...snapshot});
			throw new Error("Stale graphics catalog");
		});
		const images = exportedIconLookup(directory, provider);
		const icon = await images.icon(pack, "item", plate.id);
		expect(decode(icon!).width).toBe(64);
		expect(openReader).toHaveBeenCalledTimes(2);
	});

	it("rejects invalid raw buffers and keeps the matching legacy tile", async () => {
		const reader = replay();
		const {provider} = publishing({...reader, getPixels() {
			return {width: 64, height: 64, data: Buffer.alloc(2)};
		}});
		const images = exportedIconLookup(directory, provider);
		expect(decode((await images.icon(pack, "item", plate.id))!).width).toBe(32);
		expect(await images.icon(pack, "item", "plate-alias")).toBeUndefined();
	});

	it("discards late A1 reads, follows A2 and keeps the same name in pack B isolated", async () => {
		const late = Promise.withResolvers<GraphicsReader>();
		const {provider, publish, openReader} = publishing();
		const images = exportedIconLookup(directory, provider);
		const other = {...pack, id: 43};
		const a2 = {...snapshot, revision: "a2", fingerprint: "2".repeat(64)};
		publish({...snapshot, packId: other.id, fingerprint: "3".repeat(64)});
		openReader.mockImplementation(async scope => {
			if (scope === snapshot) { return late.promise; }
			const seed = scope.packId === other.id ? 42 : 41;
			const reader = replay();
			return {...reader, getPixels(type: string, name: string) {
				const image = PNG.sync.read(reader.getIcon(type, name)!.png);
				image.data[0] = seed;
				return image;
			}};
		});
		const first = images.icon(pack, "item", plate.id);
		publish(a2);
		const second = await images.icon(pack, "item", plate.id);
		expect(decode(second!).data[0]).toBe(41);
		late.resolve(replay());
		expect(await first).toBe(second);
		expect(decode((await images.icon(other, "item", plate.id))!).data[0]).toBe(42);
		expect(await images.icon(pack, "item", plate.id)).toBe(second);
		expect(openReader).toHaveBeenCalledTimes(3);
	});
});

describe("Discord tile preparation", () => {
	it("accepts encoded tiles from the existing emoji tools, including the old 32px quality overlay", async () => {
		const assets = await exportedIconLookup(directory).itemAssets(pack);
		const base = assets.icon("item", plate.id)!;
		const badge = assets.icon("quality", "legendary")!;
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
