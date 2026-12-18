import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {PNG} from "pngjs";
import type {ExportMetadata} from "@clusterio/lib";
import type {ImageExport} from "../index.js";
import {SAMPLE_ACHIEVEMENT_ID, SAMPLE_TECHNOLOGY_ID, type IconPack} from "./iconPack.js";

type Category = "achievement" | "technology";

function emptyTiles() {
	return {
		achievement: new Map<string, () => string>(),
		technology: new Map<string, () => string>(),
	};
}

// Index valid coordinates once. Encode only the tiles actually requested by Discord or the preview.
async function readTiles(directory: string, metadata: string, spritesheet: string) {
	const data: ExportMetadata = JSON.parse(await readFile(join(directory, metadata), "utf8"));
	const tiles = emptyTiles();
	if (!data.achievement?.length && !data.technology?.length) { return tiles; }

	const bytes = await readFile(join(directory, spritesheet));
	// Bound the decoded image before pngjs allocates its RGBA buffer.
	if (bytes.length < 24 || bytes.toString("ascii", 12, 16) !== "IHDR"
		|| bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 16_777_216) { return tiles; }
	const sheet = await new Promise<PNG>((resolve, reject) => {
		new PNG().parse(bytes, (error, image) => {
			if (error) { reject(error); } else { resolve(image); }
		});
	});
	for (const category of ["achievement", "technology"] as const) {
		for (const {name, icon} of data[category] ?? []) {
			if (!icon) { continue; }
			const {x, y, size} = icon;
			if (![x, y, size].every(Number.isInteger) || size !== 32 || x < 0 || y < 0
				|| x + size > sheet.width || y + size > sheet.height) { continue; }
			let encoded: string | undefined;
			tiles[category].set(name, () => {
				if (!encoded) {
					const tile = new PNG({width: size, height: size});
					PNG.bitblt(sheet, tile, x, y, size, size, 0, 0);
					encoded = PNG.sync.write(tile).toString("base64");
				}
				return encoded;
			});
		}
	}
	return tiles;
}

/** Clusterio names static assets by content hash. Re-exporting a pack naturally invalidates its cache. */
export function exportedIconLookup(directory = "static") {
	const cache = new Map<string, ReturnType<typeof readTiles>>();
	const load = async (pack: IconPack | undefined) => {
		const assets = pack?.exportManifest?.assets;
		if (!pack || pack.isDeleted || !assets || !/^metadata\.[a-f0-9]{40}\.json$/.test(assets.metadata)
			|| !/^spritesheet\.[a-f0-9]{40}\.png$/.test(assets.spritesheet)) { return undefined; }
		const key = `${assets.metadata}:${assets.spritesheet}`;
		let tiles = cache.get(key);
		if (!tiles) {
			if (cache.size >= 2) { cache.delete(cache.keys().next().value!); }
			tiles = readTiles(directory, assets.metadata, assets.spritesheet).catch(() => {
				// A missing or incomplete export must never interrupt a notification.
				if (cache.get(key) === tiles) { cache.delete(key); }
				return emptyTiles();
			});
			cache.set(key, tiles);
		}
		return tiles;
	};
	return {
		async icon(pack: IconPack | undefined, category: Category, id: string) {
			return (await load(pack))?.[category].get(id)?.();
		},
		async preview(pack: IconPack | undefined): Promise<ImageExport> {
			const tiles = await load(pack);
			return {
				achievements: tiles?.achievement.size ?? 0,
				research: tiles?.technology.size ?? 0,
				achievementIcon: tiles?.achievement.get(SAMPLE_ACHIEVEMENT_ID)?.(),
				researchIcon: tiles?.technology.get(SAMPLE_TECHNOLOGY_ID)?.(),
			};
		},
	};
}
