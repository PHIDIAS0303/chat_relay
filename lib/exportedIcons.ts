import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {PNG} from "pngjs";
import {assetLibrary} from "./assetLibrary.js";
import type {AssetConnection, AssetSnapshot, InventoryIcon} from "@solarcloud7/clusterio-asset-library";
import {ValidationError, type ExportLocale, type ExportMetadata} from "@clusterio/lib";
import {itemLabel, type ItemAssets} from "./items.js";
import {exportKey, readTile, thumbnail} from "./iconTiles.js";
import {readImage, standardFiles, standardSnapshot} from "./graphics.js";
import {ICON_TYPES} from "./iconReport.js";
import type {IconRef} from "./iconRegistry.js";
import type {ImageExport} from "../index.js";
import {SAMPLE_ACHIEVEMENT_ID, SAMPLE_TECHNOLOGY_ID, type IconPack} from "./iconPack.js";

const inventory = [...ICON_TYPES, "quality"] as const;
const categories = ["achievement", "technology", ...inventory] as const;
type Category = typeof categories[number];
type Tile = {row?: InventoryIcon; x?: number; y?: number; encoded?: string};
type Tiles = Record<Category, Map<string, Tile>>;
type Index = {tiles: Tiles; snapshot: AssetSnapshot; revision: string};
export type CatalogTile = {ref: IconRef; label: string; x?: number; y?: number; digest?: string};

// Clusterio supplies dashboard sheet coordinates and placeholders for unillustrated prototypes.
// All image selection, including cross-source ambiguity, belongs to the library.
function coordinates(tiles: Tiles, metadata: ExportMetadata) {
	for (const category of inventory) {
		const rows = metadata[category] ?? (category === "space-location" ? metadata.planet : undefined);
		if (!Array.isArray(rows)) { continue; }
		const ordered = new Map<string, Tile>();
		const repeated = new Set<string>();
		for (const row of rows) {
			if (!row || typeof row.name !== "string" || !row.name || row.name.length > 200) { continue; }
			if (ordered.has(row.name)) { repeated.add(row.name); continue; }
			const tile = tiles[category].get(row.name);
			ordered.set(row.name, tile && row.icon ? {...tile, x: row.icon.x, y: row.icon.y} : {});
		}
		for (const name of repeated) { ordered.delete(name); }
		tiles[category] = ordered;
	}
}

async function indexSnapshot(directory: string, pack: IconPack, snapshot: AssetSnapshot): Promise<Index | undefined> {
	const tiles: Tiles = {
		achievement: new Map(), technology: new Map(), item: new Map(), quality: new Map(), "space-location": new Map(),
		entity: new Map(), "virtual-signal": new Map(), fluid: new Map(),
	};
	const rows = await snapshot.getInventory(categories);
	let enhanced = false;
	for (const row of rows) {
		const category = categories.find(key => key === row?.category);
		if (!category || typeof row.name !== "string" || !row.name || row.name.length > 200
			|| typeof row.type !== "string" || !row.type || !/^[a-f0-9]{64}$/.test(row.digest)
			|| !["enhanced", "standard"].includes(row.source) || tiles[category].has(row.name)) {
			throw new Error("Invalid asset inventory");
		}
		if (row.source === "enhanced") { enhanced = true; }
		tiles[category].set(row.name, {row});
	}
	const files = standardFiles(pack);
	if (!enhanced && files) {
		coordinates(tiles, JSON.parse(await readFile(join(directory, files.metadata), "utf8")));
	}
	snapshot.assertCurrent();
	const key = JSON.stringify([pack.id, snapshot.identity, exportKey(pack)]);
	const revision = enhanced ? `graphics:${createHash("sha256").update(key).digest("hex")}` : exportKey(pack);
	return revision ? {tiles, snapshot, revision} : undefined;
}

async function encoded(index: Index | undefined, category: Category, id: string) {
	const tile = index?.tiles[category].get(id);
	if (!index || !tile?.row) { return undefined; }
	try {
		if (!tile.encoded) {
			const image = await readImage(index.snapshot, tile.row);
			if (image) { tile.encoded = PNG.sync.write(image).toString("base64"); }
		}
		index.snapshot.assertCurrent();
		return tile.encoded;
	} catch { return undefined; }
}

async function selected({tiles, snapshot}: Index, ref: IconRef) {
	const row = tiles[ref.category].get(ref.id)?.row;
	const badge = ref.quality && tiles.quality.get(ref.quality)?.row;
	const base = row && await readImage(snapshot, row);
	return readTile(ref, base, badge ? await readImage(snapshot, badge) : undefined);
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

// Omitted connections read a standalone directory. A failed controller connection disables artwork.
export function exportedIconLookup(directory = "static", connection?: AssetConnection | null) {
	const enabled = Boolean(assetLibrary) && connection !== null;
	const namesFor = assetCache<Map<string, string>>();
	const indices = assetCache<Index | undefined>();
	const states = new Map<number, {revision?: string; key?: string; generation: number; stop?: () => void}>();
	let changed = () => {};

	function observe(pack: IconPack) {
		const id = pack.id;
		let state = states.get(id);
		if (!state) {
			state = {generation: 0};
			states.set(id, state);
		}
		if (connection && !state.stop) {
			const current = state;
			try {
				current.stop = connection.forPack(id).onChange(() => {
					current.generation += 1;
					current.revision = undefined;
					changed();
				});
				current.generation += 1;
				current.revision = undefined;
			} catch { /* Use verified standard files until a subscription succeeds. */ }
		}
		return state;
	}

	function revision(pack: IconPack | undefined) {
		if (!enabled || !pack || pack.isDeleted) { return undefined; }
		const state = states.get(pack.id);
		const key = exportKey(pack);
		if (state && state.key === key) { return state.revision; }
		return connection ? undefined : key;
	}

	async function load(pack: IconPack | undefined): Promise<Index | undefined> {
		if (!enabled || !pack || pack.isDeleted) { return undefined; }
		for (let attempt = 0; attempt < 2; attempt++) {
			const key = exportKey(pack);
			const state = observe(pack);
			const generation = state.generation;
			const cacheKey = JSON.stringify([pack.id, key, generation]);
			const index = connection && !state.stop ? undefined : await indices(cacheKey, async () => {
				const snapshot = connection ? await connection.forPack(pack.id).snapshot()
					: await standardSnapshot(directory, pack, false);
				return snapshot && indexSnapshot(directory, pack, snapshot);
			}, state);
			if (pack.isDeleted) { return undefined; }
			if (state.generation !== generation || key !== exportKey(pack)) { continue; }
			let active = index;
			if (!active && connection && key) {
				// Never assign an enhanced revision to fallback art. Retry the connection on the next request.
				try {
					const standard = await standardSnapshot(directory, pack, true);
					if (standard) { active = await indexSnapshot(directory, pack, standard); }
				} catch { /* Missing or corrupt pack. */ }
			}
			try { active?.snapshot.assertCurrent(); } catch { continue; }
			if (state.generation !== generation || key !== exportKey(pack) || pack.isDeleted) { continue; }
			state.key = key;
			state.revision = active?.revision;
			return active;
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
		onChange(listener: () => void) { changed = listener; },
		async close() {
			for (const state of states.values()) { state.stop?.(); }
			states.clear();
			await connection?.close();
		},
		async prepare(pack: IconPack | undefined) {
			if (pack && connection && !states.get(pack.id)?.stop) { return (await load(pack))?.revision; }
			return revision(pack) ?? (await load(pack))?.revision;
		},
		async available(packs: Iterable<IconPack>) {
			if (!enabled) { return () => false; }
			const ids = new Set<number>();
			for (const pack of packs) {
				if (!pack.isDeleted && (standardFiles(pack) || await this.prepare(pack))) { ids.add(pack.id); }
			}
			return (pack: IconPack) => ids.has(pack.id);
		},
		async catalog(pack: IconPack | undefined, variants: IconRef[] = []) {
			const [loaded, names] = await Promise.all([load(pack), itemNames(pack)]);
			if (!loaded) { return undefined; }
			const entries: CatalogTile[] = [];
			const labels = names ?? new Map();
			for (const category of inventory) {
				for (const [id, {x, y, row}] of loaded.tiles[category]) {
					const label = itemLabel(labels, category, id);
					entries.push({ref: {category, id}, label, x, y, digest: row?.digest});
				}
			}
			for (const {category, id, quality} of variants) {
				if (category !== "item" || !quality) { continue; }
				const {ref, digest} = await selected(loaded, {category, id, quality});
				if (!digest) { continue; }
				const {x, y} = loaded.tiles.item.get(id)!;
				entries.push({ref, label: itemLabel(labels, category, id), x, y, digest});
			}
			if (revision(pack) !== loaded.revision) { throw new ValidationError("Export changed"); }
			return entries.length ? {entries, revision: loaded.revision} : undefined;
		},
		async selection(pack: IconPack, refs: IconRef[], expected: string) {
			const loaded = await load(pack);
			if (!loaded || loaded.revision !== expected) { throw new ValidationError("Export changed"); }
			const result = [];
			for (const ref of refs) {
				try { result.push(await selected(loaded, ref)); } catch { result.push(readTile(ref)); }
			}
			try { loaded.snapshot.assertCurrent(); } catch { throw new ValidationError("Export changed"); }
			if (revision(pack) !== expected) { throw new ValidationError("Export changed"); }
			return result;
		},
		async thumbnails(pack: IconPack | undefined, refs: IconRef[], expected: string) {
			if (!pack || expected !== revision(pack)) { throw new ValidationError("Export changed"); }
			const tiles = await this.selection(pack, refs, expected);
			return tiles.map(tile => (tile.image ? thumbnail(tile.image) : null));
		},
		async itemAssets(pack: IconPack | undefined): Promise<ItemAssets> {
			const [loaded, names] = await Promise.all([load(pack), itemNames(pack)]);
			return {names: names ?? new Map(), icon: (category, id) => encoded(loaded, category, id)};
		},
		async icon(pack: IconPack | undefined | (() => IconPack | undefined), category: Category, id: string) {
			const current = () => (typeof pack === "function" ? pack() : pack);
			const loaded = await load(current());
			const icon = await encoded(loaded, category, id);
			return loaded?.revision === revision(current()) ? icon : undefined;
		},
		async preview(pack: IconPack | undefined): Promise<ImageExport> {
			const index = await load(pack);
			const [achievementIcon, researchIcon, ironPlateIcon] = await Promise.all([
				encoded(index, "achievement", SAMPLE_ACHIEVEMENT_ID),
				encoded(index, "technology", SAMPLE_TECHNOLOGY_ID),
				encoded(index, "item", "iron-plate"),
			]);
			if (!index || index.revision !== revision(pack)) { return {achievements: 0, research: 0}; }
			return {
				achievements: index.tiles.achievement.size, research: index.tiles.technology.size,
				achievementIcon, researchIcon, ironPlateIcon,
			};
		},
	};
}
