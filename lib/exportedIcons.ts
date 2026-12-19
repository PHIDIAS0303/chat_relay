import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {PNG} from "pngjs";
import {ValidationError, type ExportLocale, type ExportMetadata} from "@clusterio/lib";
import {itemLabel, type ItemAssets} from "./items.js";
import {exportKey, pixelDigest, readTile, thumbnail} from "./iconTiles.js";
import {graphicsIcons, graphicsSnapshot, type GraphicsProvider, type GraphicsSnapshot} from "./graphics.js";
import type {IconRef} from "./iconRegistry.js";
import type {ImageExport} from "../index.js";
import {SAMPLE_ACHIEVEMENT_ID, SAMPLE_TECHNOLOGY_ID, type IconPack} from "./iconPack.js";

const inventory = ["item", "quality", "space-location"] as const;
const categories = ["achievement", "technology", ...inventory] as const;
type Category = typeof categories[number];
type Tile = {crop?: () => PNG | undefined; x?: number; y?: number; digest?: string; encoded?: string};
type Tiles = Record<Category, Map<string, Tile>>;
export type CatalogTile = {ref: IconRef; label: string; x?: number; y?: number; digest?: string};

function emptyTiles(): Tiles {
	return {
		achievement: new Map(), technology: new Map(), item: new Map(), quality: new Map(), "space-location": new Map(),
	};
}

function encoded(tile?: Tile) {
	if (!tile?.crop || tile.encoded) { return tile?.encoded; }
	const image = tile.crop();
	if (image) { tile.encoded = PNG.sync.write(image).toString("base64"); }
	return tile.encoded;
}

function selected(tiles: Tiles, ref: IconRef) {
	return readTile(ref, tiles[ref.category].get(ref.id)?.crop?.(),
		ref.quality ? tiles.quality.get(ref.quality)?.crop?.() : undefined);
}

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
			if (category !== "achievement" && category !== "technology") { tiles[category].set(name, {}); }
			if (!icon) { continue; }
			const {x, y, size} = icon;
			if (![x, y, size].every(Number.isInteger) || size !== 32 || x < 0 || y < 0
				|| x + size > sheet.width || y + size > sheet.height) { continue; }
			tiles[category].set(name, {x, y, crop() {
				const image = new PNG({width: size, height: size});
				PNG.bitblt(sheet, image, x, y, size, size, 0, 0);
				return image;
			}});
		}
	}
	return tiles;
}

// One bounded index per published snapshot. Keep the reader, never materialize every alias as a PNG.
async function readGraphics(provider: GraphicsProvider, snapshot: GraphicsSnapshot, ordinary?: Tiles) {
	const reader = await provider.openReader(snapshot);
	const tiles = emptyTiles();
	for (const category of categories) {
		// Mixed sources have no shared sheet. Legacy coordinates must not be reused in the dashboard.
		for (const [name, {crop}] of ordinary?.[category] ?? []) {
			tiles[category].set(name, {crop});
		}
		for (const {name, crop} of graphicsIcons(reader, category)) {
			const fallback = ordinary?.[category].get(name);
			tiles[category].set(name, {crop: () => crop() ?? fallback?.crop?.()});
		}
	}
	return tiles;
}

// Share pending reads, retry missing files, and invalidate each export independently by content hash.
function assetCache<T>() {
	const cache = new Map<string, {owner?: object; pending: Promise<T | undefined>}>();
	return (key: string, read: () => Promise<T>, owner?: object) => {
		const hit = cache.get(key);
		if (hit && hit.owner === owner) { return hit.pending; }
		if (!hit && cache.size >= 2) { cache.delete(cache.keys().next().value!); }
		const pending = read().catch(() => {
			if (cache.get(key)?.pending === pending) { cache.delete(key); }
			return undefined;
		});
		cache.set(key, {owner, pending});
		return pending;
	};
}

export function exportedIconLookup(directory = "static", provider?: GraphicsProvider) {
	const tilesFor = assetCache<Tiles>();
	const graphicsFor = assetCache<Tiles>();
	const namesFor = assetCache<Map<string, string>>();
	const failed = new WeakSet<GraphicsSnapshot>();

	function source(pack: IconPack | undefined) {
		const ordinary = exportKey(pack);
		const snapshot = pack && !pack.isDeleted ? graphicsSnapshot(provider, pack.id) : undefined;
		if (!snapshot) { return {revision: ordinary}; }
		// The fallback sheet can change independently of the provider. No filesystem path goes on the wire.
		const key = JSON.stringify([snapshot.packId, snapshot.revision, snapshot.fingerprint, ordinary]);
		return {snapshot, revision: `graphics:${createHash("sha256").update(key).digest("hex")}`};
	}
	// An advertised catalog can fail to open. Never bind fallback art to the published fingerprint.
	function revision(pack: IconPack | undefined) {
		const active = source(pack);
		return active.snapshot && failed.has(active.snapshot) ? exportKey(pack) : active.revision;
	}

	function legacy(pack: IconPack | undefined) {
		const assets = pack?.exportManifest?.assets;
		if (!pack || pack.isDeleted || !assets || !/^metadata\.[a-f0-9]{40}\.json$/.test(assets.metadata)
			|| !/^spritesheet\.[a-f0-9]{40}\.png$/.test(assets.spritesheet)) { return undefined; }
		const key = `${assets.metadata}:${assets.spritesheet}`;
		return tilesFor(key, () => readTiles(directory, assets.metadata, assets.spritesheet));
	}

	async function load(pack: IconPack | undefined) {
		// Retry once if publication overtook an in-flight read. Never return the late revision.
		for (let attempt = 0; attempt < 2; attempt++) {
			const {snapshot, revision: key} = source(pack);
			if (!key) { return undefined; }
			const ordinary = await legacy(pack);
			const extra = provider && snapshot && await graphicsFor(`${key}:${Boolean(ordinary)}`,
				() => readGraphics(provider, snapshot, ordinary), snapshot);
			// An identical restore can have the same fingerprint but a revoked reader.
			const current = source(pack);
			if (key !== current.revision || snapshot !== current.snapshot) { continue; }
			if (snapshot) {
				if (extra) { failed.delete(snapshot); } else { failed.add(snapshot); }
			}
			return {tiles: extra ?? ordinary, revision: extra ? key : exportKey(pack)};
		}
		return undefined;
	}

	async function itemNames(pack: IconPack | undefined) {
		const file = !pack?.isDeleted && pack?.exportManifest?.assets.locale;
		return file && /^locale\.[a-f0-9]{40}\.json$/.test(file) ? namesFor(file, async () => {
			const entries: ExportLocale = JSON.parse(await readFile(join(directory, file), "utf8"));
			return new Map(entries);
		}) : undefined;
	}
	return {
		itemNames, revision,
		async catalog(pack: IconPack | undefined, variants: IconRef[] = []) {
			const [loaded, names] = await Promise.all([load(pack), itemNames(pack)]);
			const tiles = loaded?.tiles;
			if (!tiles) { return undefined; }
			const entries: CatalogTile[] = [];
			const labels = names ?? new Map();
			for (const category of inventory) {
				for (const [id, tile] of tiles[category]) {
					if (!tile.digest) {
						const image = tile.crop?.();
						if (image) { tile.digest = pixelDigest(image); }
					}
					const {x, y, digest} = tile;
					entries.push({ref: {category, id}, label: itemLabel(labels, category, id), x, y, digest});
				}
			}
			// Recheck only registered combinations, never the entire item by quality matrix.
			for (const {category, id, quality} of variants) {
				if (category !== "item" || !quality) { continue; }
				const {ref, digest} = selected(tiles, {category, id, quality});
				if (!digest) { continue; }
				const {x, y} = tiles.item.get(id)!;
				entries.push({ref, label: itemLabel(labels, category, id), x, y, digest});
			}
			return entries.length ? {entries, revision: loaded.revision} : undefined;
		},
		async selection(pack: IconPack, refs: IconRef[], expected: string) {
			const loaded = await load(pack);
			if (loaded?.revision !== expected || revision(pack) !== expected) {
				throw new ValidationError("Export changed");
			}
			return refs.map(ref => (loaded.tiles ? selected(loaded.tiles, ref) : readTile(ref)));
		},
		async thumbnails(pack: IconPack | undefined, refs: IconRef[], expected: string) {
			if (!pack || expected !== revision(pack)) { throw new ValidationError("Export changed"); }
			const tiles = await this.selection(pack, refs, expected);
			return tiles.map(tile => (tile.image ? thumbnail(tile.image) : null));
		},
		async itemAssets(pack: IconPack | undefined): Promise<ItemAssets> {
			const [loaded, names] = await Promise.all([load(pack), itemNames(pack)]);
			return {names: names ?? new Map(), icon: (category, id) => encoded(loaded?.tiles?.[category].get(id))};
		},
		async icon(pack: IconPack | undefined | (() => IconPack | undefined), category: Category, id: string) {
			const loaded = await load(typeof pack === "function" ? pack() : pack);
			// An instance can be reassigned while its catalog is opening.
			if (typeof pack === "function" && loaded?.revision !== revision(pack())) { return undefined; }
			return encoded(loaded?.tiles?.[category].get(id));
		},
		async preview(pack: IconPack | undefined): Promise<ImageExport> {
			const tiles = (await load(pack))?.tiles;
			return {
				achievements: tiles?.achievement.size ?? 0,
				research: tiles?.technology.size ?? 0,
				achievementIcon: encoded(tiles?.achievement.get(SAMPLE_ACHIEVEMENT_ID)),
				researchIcon: encoded(tiles?.technology.get(SAMPLE_TECHNOLOGY_ID)),
			};
		},
	};
}
