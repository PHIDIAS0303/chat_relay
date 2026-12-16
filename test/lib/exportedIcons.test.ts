import {join} from "node:path";
import {PNG} from "pngjs";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import {previewPack, SAMPLE_ACHIEVEMENT_ID, type IconPack} from "../../lib/iconPack.js";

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
		const tile = PNG.sync.read(Buffer.from((await lookup(pack(1), id))!, "base64"));
		expect([tile.width, tile.height]).toEqual([32, 32]);
		expect([...tile.data.subarray(0, 4)]).toEqual([10, 20, 30, 255]);
		const updated = `metadata.${"c".repeat(40)}.json`;
		files.set(join("static", updated), JSON.stringify({item}));
		expect(await lookup(pack(1, {metadata: updated, spritesheet}), id)).toBeUndefined();
	});

	it("falls back on missing, unsafe or corrupt exports and ignores out-of-bounds coordinates", async () => {
		const lookup = exportedIconLookup();
		expect(await lookup(undefined, id)).toBeUndefined();
		expect(await lookup(pack(1, {metadata: "../metadata.json", spritesheet}), id)).toBeUndefined();
		expect(await lookup(pack(1), id)).toBeUndefined();
		files.set(join("static", metadata), "invalid");
		expect(await lookup(pack(1), id)).toBeUndefined();
		files.set(join("static", metadata), JSON.stringify({
			achievement: [{name: id, icon: {x: 32, y: 0, size: 32}}],
		}));
		files.set(join("static", spritesheet), PNG.sync.write(new PNG({width: 32, height: 32, fill: true})));
		expect(await lookup(pack(1), id)).toBeUndefined();
	});
});
