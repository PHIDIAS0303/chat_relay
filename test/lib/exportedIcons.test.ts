import {expect, it, vi} from "vitest";
import {AssetLibrary} from "@solarcloud7/clusterio-asset-library";
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import {decode, pack, publishing, replay} from "./graphicsFixture.js";

it("uses catalog revisions even when the standard manifest changes or advertises absent files", async () => {
	const {provider, publish, open} = publishing();
	const images = exportedIconLookup("static", provider, vi.fn());
	const first = await images.catalog(pack);
	expect(first?.entries).toHaveLength(9);
	const advertised = {...pack, exportManifest: {assets: {
		metadata: `metadata.${"a".repeat(40)}.json`, spritesheet: `spritesheet.${"b".repeat(40)}.png`,
	}}};
	expect((await images.catalog(advertised))?.revision).toBe(first!.revision);
	expect(open).toHaveBeenCalledOnce();
	expect(decode((await images.icon(advertised, "space-location", "nauvis"))!).width).toBe(128);
	publish();
	expect(images.revision(advertised)).toBeUndefined();
	expect(await images.prepare(advertised)).toBeUndefined();
	expect(await images.catalog(advertised)).toBeUndefined();
	expect(await images.preview(advertised)).toEqual({achievements: 0, research: 0});
	publish(replay());
	expect((await images.catalog(advertised))?.revision).not.toBe(first!.revision);
	await images.close();
});

it("does not read standard manifest fields when a provider is absent", async () => {
	const read = vi.fn(() => { throw Error("unexpected standard read"); });
	const assets = {get metadata() { return read(); }, get spritesheet() { return read(); }};
	const current = {...pack, exportManifest: {assets}};
	const controller = {modPacks: new Map([[pack.id, current]]), instances: new Map(), config: new Map()};
	const connection = await AssetLibrary.connect({controller});
	const images = exportedIconLookup("static", connection, vi.fn());
	expect(await images.prepare(current)).toBeUndefined();
	expect(await images.icon(current, "item", "iron-plate")).toBeUndefined();
	expect(read).not.toHaveBeenCalled();
	await images.close();
});

it("rejects a non-catalog inventory instead of mixing it into approved artwork", async () => {
	const reader = replay();
	const [item] = await reader.getInventory(["item"]);
	// @ts-expect-error The provider promises catalog artwork only.
	reader.getInventory.mockResolvedValueOnce([{...item, source: "standard"}]);
	const images = exportedIconLookup("static", publishing(reader).provider, vi.fn());
	expect(await images.catalog(pack)).toBeUndefined();
	expect(images.revision(pack)).toBeUndefined();
	expect((await images.catalog(pack))?.revision).toMatch(/^graphics:/);
});
