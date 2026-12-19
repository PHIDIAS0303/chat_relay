import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {PNG} from "pngjs";
import type {ExportLocale, ExportMetadata} from "@clusterio/lib";
import {itemLabel, type ItemAssets} from "./items.js";
import {pixelDigest, overlayQuality} from "./iconTiles.js";
import type {IconRef} from "./iconRegistry.js";
import type {ImageExport} from "../index.js";
import {SAMPLE_ACHIEVEMENT_ID, SAMPLE_TECHNOLOGY_ID, type IconPack} from "./iconPack.js";

const categories = ["achievement", "technology", "item", "quality", "space-location"] as const;
type Category = typeof categories[number];
export type CatalogTile = {ref: IconRef; label: string; x?: number; y?: number; digest?: string};

function emptyTiles() {
	return {
		crops: new Map<string, () => PNG>(),
		entries: new Map<string, Omit<CatalogTile, "label">>(),
		achievement: new Map<string, () => string>(),
		technology: new Map<string, () => string>(),
		item: new Map<string, () => string>(),
		quality: new Map<string, () => string>(),
		"space-location": new Map<string, () => string>(),
	};
}

// Index valid coordinates once. Encode only the tiles actually requested by Discord or the preview.
async function readTiles(directory: string, metadata: string, spritesheet: string) {
	const data: ExportMetadata = JSON.parse(await readFile(join(directory, metadata), "utf8"));
	const tiles = emptyTiles();
	// Clusterio exports planets and other destinations together. Older packs may use planet.
	const entries = (category: Category) => data[category] ?? (category === "space-location" ? data.planet : undefined);
	if (!categories.some(category => entries(category)?.length)) { return tiles; }

	const bytes = await readFile(join(directory, spritesheet));
	// Bound the decoded image before pngjs allocates its RGBA buffer.
	if (bytes.length < 24 || bytes.toString("ascii", 12, 16) !== "IHDR"
		|| bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 16_777_216) { return tiles; }
	const sheet = await new Promise<PNG>((resolve, reject) => {
		new PNG().parse(bytes, (error, image) => {
			if (error) { reject(error); } else { resolve(image); }
		});
	});
	for (const category of categories) {
		for (const {name, icon} of entries(category) ?? []) {
			if (typeof name !== "string" || !name || name.length > 200) { continue; }
			const entry: Omit<CatalogTile, "label"> | undefined =
				category !== "achievement" && category !== "technology"
					? {ref: {category, id: name}} : undefined;
			if (entry) { tiles.entries.set(`${category}:${name}`, entry); }
			if (!icon) { continue; }
			const {x, y, size} = icon;
			if (![x, y, size].every(Number.isInteger) || size !== 32 || x < 0 || y < 0
				|| x + size > sheet.width || y + size > sheet.height) { continue; }
			const crop = () => {
				const tile = new PNG({width: size, height: size});
				PNG.bitblt(sheet, tile, x, y, size, size, 0, 0);
				return tile;
			};
			if (entry) {
				tiles.crops.set(`${category}:${name}`, crop);
				entry.x = x;
				entry.y = y;
				entry.digest = pixelDigest(crop());
			}
			let encoded: string | undefined;
			tiles[category].set(name, () => {
				if (!encoded) {
					encoded = PNG.sync.write(crop()).toString("base64");
				}
				return encoded;
			});
		}
	}
	return tiles;
}

// Share pending reads, retry missing files, and invalidate each export independently by content hash.
function assetCache<T>() {
	const cache = new Map<string, Promise<T | undefined>>();
	return (key: string, read: () => Promise<T>) => {
		let pending = cache.get(key);
		if (!pending) {
			if (cache.size >= 2) { cache.delete(cache.keys().next().value!); }
			pending = read().catch(() => {
				if (cache.get(key) === pending) { cache.delete(key); }
				return undefined;
			});
			cache.set(key, pending);
		}
		return pending;
	};
}

export function exportedIconLookup(directory = "static") {
	const tilesFor = assetCache<ReturnType<typeof emptyTiles>>();
	const namesFor = assetCache<Map<string, string>>();
	const load = (pack: IconPack | undefined) => {
		const assets = pack?.exportManifest?.assets;
		if (!pack || pack.isDeleted || !assets || !/^metadata\.[a-f0-9]{40}\.json$/.test(assets.metadata)
			|| !/^spritesheet\.[a-f0-9]{40}\.png$/.test(assets.spritesheet)) { return undefined; }
		const key = `${assets.metadata}:${assets.spritesheet}`;
		return tilesFor(key, () => readTiles(directory, assets.metadata, assets.spritesheet));
	};
	async function itemNames(pack: IconPack | undefined) {
		const file = !pack?.isDeleted && pack?.exportManifest?.assets.locale;
		return file && /^locale\.[a-f0-9]{40}\.json$/.test(file) ? namesFor(file, async () => {
			const entries: ExportLocale = JSON.parse(await readFile(join(directory, file), "utf8"));
			return new Map(entries);
		}) : undefined;
	}
	return {
		itemNames,
		async catalog(pack: IconPack | undefined, variants: IconRef[] = []): Promise<CatalogTile[] | undefined> {
			const [tiles, {names}] = await Promise.all([load(pack), this.itemAssets(pack)]);
			if (!tiles?.entries.size) { return undefined; }
			const entries = [...tiles.entries.values()];
			// Recheck only registered combinations, never the entire item by quality matrix.
			for (const {category, id, quality} of variants) {
				if (category !== "item" || !quality) { continue; }
				const base = tiles.entries.get(`item:${id}`);
				const image = tiles.crops.get(`item:${id}`)?.();
				const badge = tiles.crops.get(`quality:${quality}`)?.();
				if (!base || !image || !badge) { continue; }
				overlayQuality(image, badge);
				entries.push({...base, ref: {category, id, quality}, digest: pixelDigest(image)});
			}
			return entries.map(tile => ({
				...tile, label: itemLabel(names, tile.ref.category, tile.ref.id),
			}));
		},
		async itemAssets(pack: IconPack | undefined): Promise<ItemAssets> {
			const [tiles, names] = await Promise.all([load(pack), itemNames(pack)]);
			return {names: names ?? new Map(), icon: (category, id) => tiles?.[category].get(id)?.()};
		},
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
