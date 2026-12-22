import {join} from "node:path";
import {PNG} from "pngjs";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import {previewPack, SAMPLE_ACHIEVEMENT_ID, SAMPLE_TECHNOLOGY_ID, type IconPack} from "../../lib/iconPack.js";

const files = new Map<string, Buffer | string>();
vi.mock("node:fs/promises", async original => ({
	...await original<typeof import("node:fs/promises")>(),
	readFile: async (path: string) => {
		if (!files.has(path)) { throw new Error("Missing export"); }
		return files.get(path);
	},
}));

const id = SAMPLE_ACHIEVEMENT_ID;
const metadata = `metadata.${"a".repeat(40)}.json`;
const spritesheet = `spritesheet.${"b".repeat(40)}.png`;
function pack(key: number, assets = {metadata, spritesheet}): IconPack {
	return {id: key, updatedAtMs: key, isDeleted: false, exportManifest: {assets}};
}

describe("Clusterio icon exports", () => {
	beforeEach(() => files.clear());

	it("keeps usable legacy neighbors, missing labels and planet coordinates without Graphics", async () => {
		const sheet = new PNG({width: 64, height: 32, fill: true});
		const gear = {name: "gear", type: "item", icon: {x: 0, y: 0, size: 32}};
		const planet = {name: "nauvis", icon: {...gear.icon, x: 32}};
		files.set(join("static", metadata), JSON.stringify({
			item: [
				gear, null, {name: "missing"}, {name: "bad", icon: {...gear.icon, x: 64}},
				{...gear, name: "ambiguous"}, {...gear, name: "ambiguous", type: "tool"},
			],
			planet: [planet],
		}));
		files.set(join("static", spritesheet), PNG.sync.write(sheet));
		const lookup = exportedIconLookup();
		const catalog = await lookup.catalog(pack(1));
		expect(catalog?.entries.map(({ref, x, y, digest}) => [ref.id, x, y, Boolean(digest)])).toEqual([
			["gear", 0, 0, true], ["missing", undefined, undefined, false],
			["bad", undefined, undefined, false], ["nauvis", 32, 0, true],
		]);
		expect(await lookup.icon(pack(1), "item", "ambiguous")).toBeUndefined();
		const newer = `metadata.${"e".repeat(40)}.json`;
		files.set(join("static", newer), JSON.stringify({"space-location": [], planet: [planet]}));
		expect(await lookup.catalog(pack(1, {metadata: newer, spritesheet}))).toBeUndefined();
	});

	it("reads an item-only pack, separates quality tiles and reloads names independently", async () => {
		const lookup = exportedIconLookup();
		const sheet = new PNG({width: 64, height: 32, fill: true});
		sheet.data.set([255, 0, 0, 255], 0);
		sheet.data.set([0, 0, 255, 255], 32 * 4);
		const item = [{name: "gear", icon: {x: 0, y: 0, size: 32}}];
		const quality = [{name: "rare", icon: {x: 32, y: 0, size: 32}}];
		files.set(join("static", metadata), JSON.stringify({item, quality}));
		files.set(join("static", spritesheet), PNG.sync.write(sheet));
		const locale = `locale.${"d".repeat(40)}.json`;
		const assets = {metadata, spritesheet, locale};
		const key = "item-name.gear";
		files.set(join("static", locale), JSON.stringify([[key, "Iron gear wheel"]]));
		const first = pack(1, assets);
		expect((await lookup.itemNames(first))?.get(key)).toBe("Iron gear wheel");
		const pixel = (icon: string) => [...PNG.sync.read(Buffer.from(icon, "base64")).data.subarray(0, 4)];
		expect(pixel((await lookup.icon(first, "item", "gear"))!)).toEqual([255, 0, 0, 255]);
		expect(pixel((await lookup.icon(first, "quality", "rare"))!)).toEqual([0, 0, 255, 255]);
		expect(await lookup.icon(first, "item", "rare")).toBeUndefined();
		const next = {...assets, locale: `locale.${"c".repeat(40)}.json`};
		files.set(join("static", next.locale), "bad locale");
		const partial = pack(1, next);
		expect(await lookup.itemNames(partial)).toBeUndefined();
		expect((await lookup.catalog(partial))?.entries.map(({label}) => label)).toEqual(["Gear", "Rare"]);
		const gear = await lookup.icon(partial, "item", "gear");
		expect(gear).toBeDefined();
		expect(gear).toEqual(await lookup.icon(first, "item", "gear"));
		files.set(join("static", next.locale), JSON.stringify([[key, "Gear"]]));
		expect((await lookup.itemNames(partial))?.get(key)).toBe("Gear");
		expect(await lookup.itemNames({...first, isDeleted: true})).toBeUndefined();
	});

	it("prefers the default and skips deleted and incomplete packs when selecting the newest export", () => {
		const first = pack(1);
		const newer = pack(2);
		const deleted = {...pack(3), isDeleted: true};
		const incomplete = pack(4, {metadata, spritesheet: ""});
		expect(previewPack(first, [newer])).toBe(first);
		expect(previewPack(incomplete, [first, newer, deleted, incomplete])).toBe(newer);
		expect(previewPack(undefined, [deleted, incomplete])).toBeUndefined();
	});

	it("isolates a single tile by achievement ID and refreshes it when a pack is re-exported", async () => {
		const sheet = new PNG({width: 64, height: 32});
		sheet.data.fill(0);
		sheet.data.set([10, 20, 30, 255], 32 * 4);
		const entry = {name: id, icon: {x: 32, y: 0, size: 32}};
		const item = [{name: id, icon: {x: 0, y: 0, size: 32}}];
		files.set(join("static", metadata), JSON.stringify({achievement: [entry], item}));
		files.set(join("static", spritesheet), PNG.sync.write(sheet));
		const lookup = exportedIconLookup();
		const tile = PNG.sync.read(Buffer.from((await lookup.icon(pack(1), "achievement", id))!, "base64"));
		expect([tile.width, tile.height]).toEqual([32, 32]);
		expect([...tile.data.subarray(0, 4)]).toEqual([10, 20, 30, 255]);
		const updated = `metadata.${"c".repeat(40)}.json`;
		files.set(join("static", updated), JSON.stringify({item}));
		expect(await lookup.icon(pack(1, {metadata: updated, spritesheet}), "achievement", id)).toBeUndefined();
	});

	it("counts only usable tiles and keeps technology and achievement names separate", async () => {
		const lookup = exportedIconLookup();
		const sheet = new PNG({width: 64, height: 32, fill: true});
		sheet.data.set([255, 0, 0, 255], 0);
		const entry = {name: SAMPLE_TECHNOLOGY_ID, icon: {x: 0, y: 0, size: 32}};
		const invalid = {name: "outside", icon: {x: 64, y: 0, size: 32}};
		const technology = [entry, invalid, {name: "no-icon"}];
		files.set(join("static", metadata), JSON.stringify({technology}));
		expect(await lookup.preview(pack(1))).toMatchObject({research: 0, achievements: 0});
		files.set(join("static", spritesheet), PNG.sync.write(sheet));
		const preview = await lookup.preview(pack(1));
		expect(preview.ironPlateIcon).toBeUndefined();
		expect(preview).toMatchObject({research: 1, achievements: 0, researchIcon: expect.any(String)});
		expect(await lookup.icon(pack(1), "technology", entry.name)).toBe(preview.researchIcon);
		expect(await lookup.icon(pack(1), "achievement", entry.name)).toBeUndefined();
		const updated = `metadata.${"c".repeat(40)}.json`;
		const achievement = [{...entry, icon: {...entry.icon, x: 32}}];
		const item = [{name: "iron-plate", icon: entry.icon}];
		files.set(join("static", updated), JSON.stringify({technology, achievement, item}));
		const next = pack(2, {metadata: updated, spritesheet});
		const refreshed = await lookup.preview(next);
		expect(refreshed).toMatchObject({research: 1, achievements: 1, ironPlateIcon: expect.any(String)});
		expect(refreshed.ironPlateIcon).toBe(await lookup.icon(next, "item", "iron-plate"));
		expect(await lookup.icon(next, "achievement", entry.name)).not.toBe(preview.researchIcon);
	});

	it("falls back on missing, unsafe or corrupt exports and ignores out-of-bounds coordinates", async () => {
		const lookup = exportedIconLookup();
		expect(await lookup.icon(undefined, "achievement", id)).toBeUndefined();
		const unsafe = pack(1, {metadata: "../metadata.json", spritesheet});
		expect(await lookup.icon(unsafe, "achievement", id)).toBeUndefined();
		expect(await lookup.icon(pack(1), "achievement", id)).toBeUndefined();
		files.set(join("static", metadata), "invalid");
		expect(await lookup.icon(pack(1), "achievement", id)).toBeUndefined();
		files.set(join("static", metadata), JSON.stringify({
			achievement: [{name: id, icon: {x: 32, y: 0, size: 32}}],
		}));
		files.set(join("static", spritesheet), PNG.sync.write(new PNG({width: 32, height: 32, fill: true})));
		expect(await lookup.icon(pack(1), "achievement", id)).toBeUndefined();
	});
});
