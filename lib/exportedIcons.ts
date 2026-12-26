import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {PNG} from "pngjs";
import type {AssetConnection, AssetSnapshot, InventoryIcon} from "@solarcloud7/clusterio-asset-library";
import {ValidationError, type ExportLocale} from "@clusterio/lib";
import {ChangedText, reasonOf} from "./diagnostics.js";
import {itemLabel, localizedLabel} from "./items.js";
import {decodeTile, readTile, thumbnail} from "./iconTiles.js";
import {readImage, readImages} from "./graphics.js";
import {isCatalogIcon} from "./iconDiff.js";
import {ICON_TYPES, type EmojiLayout} from "./iconReport.js";
import type {IconRef} from "./iconRegistry.js";
import type {ImageExport} from "../index.js";
import {SAMPLE_ACHIEVEMENT_ID, SAMPLE_TECHNOLOGY_ID, type IconPack} from "./iconPack.js";

const inventory = [...ICON_TYPES, "quality"] as const;
const categories = ["achievement", "technology", ...inventory] as const;
type Category = typeof categories[number];
type Tile = {row: InventoryIcon; encoded?: string};
type Tiles = Record<Category, Map<string, Tile>>;
type ImageFailed = (category: Category, id: string, err: unknown) => void;
type Index = {
	tiles: Tiles; snapshot: AssetSnapshot; revision: string; failed: ImageFailed;
	effects: ReadonlyMap<string, InventoryIcon>;
	previews: Map<string, string>;
};
/** A failure is kept until it is known whether the pack still has a catalog. */
type State = {revision?: string; generation: number; stop?: () => void; failure?: {cause: unknown}};
export type CatalogTile = {ref: IconRef; label: string; digest?: string};
export type EmojiCatalog = {entries: CatalogTile[]; effects: Index["effects"]; revision: string};

// Only some corpses are remnants. Explosions such as laser-bubble have no name hint.
function isEffect(row: InventoryIcon) {
	return row.category === "entity" && (row.type === "explosion" || row.type === "rail-remnants"
		|| (row.type === "corpse" && row.name.endsWith("-remnants")));
}

// The published 0.9.0 reader predates this optional snapshot capability.
interface MenuGroup {
	id: string;
	localeKey: string;
	icon?: {type: "item-group"; name: string};
	subgroups: readonly {members: readonly Pick<InventoryIcon, "category" | "type" | "name">[]}[];
}
type MenuSnapshot = AssetSnapshot & {
	getIconMenu?(categories: readonly string[]): Promise<{groups: readonly MenuGroup[]} | undefined>;
};

// A removed effect can supply a slot only if no eligible object with the same
// artwork has a place in the usable menu. The first such slot wins in menu order.
function excludeEffects(index: Index, groups: EmojiLayout["groups"]) {
	if (!index.effects.size) { return groups; }
	const listed = new Set(groups.flatMap(group => group.rows.flat()));
	const placed = new Set<string>();
	const fallback = new Map<string, string>();
	for (const category of ICON_TYPES) {
		for (const [id, {row}] of index.tiles[category]) {
			if (!isCatalogIcon({category, id})) { continue; }
			const key = `${category}:${id}`;
			if (listed.has(key)) {
				placed.add(row.digest);
			} else if (!fallback.has(row.digest)) {
				fallback.set(row.digest, key);
			}
		}
	}
	const effects = new Map([...index.effects].map(([id, row]) => [`entity:${id}`, row.digest]));
	function slot(key: string) {
		const digest = effects.get(key);
		if (!digest) { return [key]; }
		const replacement = fallback.get(digest);
		if (!replacement || placed.has(digest)) { return []; }
		placed.add(digest);
		return [replacement];
	}
	return groups.map(group => ({
		...group,
		rows: group.rows.map(row => row.flatMap(slot)).filter(row => row.length),
	})).filter(group => group.rows.length);
}

async function readLayout(index: Index, packId: number, names?: Map<string, string>): Promise<EmojiLayout | undefined> {
	const snapshot: MenuSnapshot = index.snapshot;
	const menu = await snapshot.getIconMenu?.(ICON_TYPES);
	if (!menu) { return undefined; }
	const available: EmojiLayout["groups"] = [];
	for (const {id, localeKey, icon, subgroups} of menu.groups) {
		if (id === "environment" || !id || icon?.type !== "item-group" || icon.name !== id) { continue; }
		const rows = subgroups.map(({members}) => members.flatMap(member => {
			const category = ICON_TYPES.find(key => key === member.category);
			if (!category || !isCatalogIcon({category, id: member.name})) { return []; }
			const row = index.tiles[category].get(member.name)?.row
				?? (category === "entity" ? index.effects.get(member.name) : undefined);
			return row && row.type === member.type ? [`${category}:${member.name}`] : [];
		})).filter(row => row.length);
		if (!rows.length) { continue; }
		const image = await snapshot.getIcon(icon);
		if (image?.source !== "enhanced") { continue; }
		const png = PNG.sync.write(decodeTile(await image.toPNG())).toString("base64");
		available.push({id, label: localizedLabel(names?.get(localeKey), id), png, rows});
	}
	const groups = excludeEffects(index, available);
	return groups.length ? {packId, revision: index.revision, groups} : undefined;
}

async function indexSnapshot(pack: IconPack, snapshot: AssetSnapshot): Promise<Omit<Index, "failed"> | undefined> {
	const tiles: Tiles = {
		achievement: new Map(), technology: new Map(), item: new Map(), quality: new Map(), "space-location": new Map(),
		entity: new Map(), "virtual-signal": new Map(), fluid: new Map(),
	};
	const rows = await snapshot.getInventory(categories);
	const effects = new Map<string, InventoryIcon>();
	for (const row of rows) {
		const category = categories.find(key => key === row?.category);
		if (!category || typeof row.name !== "string" || !row.name || row.name.length > 200
			|| typeof row.type !== "string" || !row.type || !/^[a-f0-9]{64}$/.test(row.digest)
			|| row.source !== "enhanced" || tiles[category].has(row.name)
			|| (category === "entity" && effects.has(row.name))) {
			throw new Error("Invalid asset inventory");
		}
		// Keep metadata for historical bindings and grid placement, never request effect pixels.
		if (isEffect(row)) {
			effects.set(row.name, row);
			continue;
		}
		tiles[category].set(row.name, {row});
	}
	snapshot.assertCurrent();
	if (!rows.length) { return undefined; }
	const key = JSON.stringify([pack.id, snapshot.identity]);
	const revision = `graphics:${createHash("sha256").update(key).digest("hex")}`;
	return {tiles, effects, snapshot, revision, previews: new Map()};
}

async function readPixels({snapshot, failed}: Index, category: Category, row: InventoryIcon) {
	const image = await readImage(snapshot, row);
	if (!image) { failed(category, row.name, "unexpected image"); }
	return image;
}

async function encoded(index: Index | undefined, category: Category, id: string) {
	const tile = index?.tiles[category].get(id);
	if (!index || !tile?.row) { return undefined; }
	try {
		if (!tile.encoded) {
			const image = await readPixels(index, category, tile.row);
			if (image) { tile.encoded = PNG.sync.write(image).toString("base64"); }
		}
		index.snapshot.assertCurrent();
		return tile.encoded;
	} catch (err) {
		index.failed(category, id, err);
		return undefined;
	}
}

async function selected(index: Index, ref: IconRef) {
	const {tiles} = index;
	const row = tiles[ref.category].get(ref.id)?.row;
	const badge = ref.quality && tiles.quality.get(ref.quality)?.row;
	const base = row && await readPixels(index, ref.category, row);
	return readTile(ref, base, badge ? await readPixels(index, "quality", badge) : undefined);
}

// Keep one grid's worth of finished previews per index. Replacing the snapshot drops its cache.
// Uploads still read and verify the original pixels independently.
const PREVIEW_LIMIT = 768;

async function previews(index: Index, refs: IconRef[], size?: 64) {
	const {tiles, snapshot, previews: cache} = index;
	const needed = new Set<InventoryIcon>();
	const entries = refs.map(ref => {
		const base = tiles[ref.category].get(ref.id)?.row;
		const badge = ref.quality ? tiles.quality.get(ref.quality)?.row : undefined;
		if (!base || (ref.quality && !badge)) { return undefined; }
		const key = [size ?? 32, base.digest, badge?.digest].join("/");
		const hit = cache.get(key);
		if (!hit) {
			needed.add(base);
			if (badge) { needed.add(badge); }
		}
		return {ref, base, badge, key, hit};
	});
	const pixels = await readImages(snapshot, [...needed], (row, err) => {
		index.failed(row.category as Category, row.name, err);
	});
	return entries.map(entry => {
		if (!entry) { return null; }
		const {ref, base, badge, key, hit} = entry;
		const found = hit ?? cache.get(key);
		if (found) { return found; }
		const {image} = readTile(ref, pixels.get(base), badge && pixels.get(badge));
		if (!image) { return null; }
		const png = thumbnail(image, size);
		if (cache.size >= PREVIEW_LIMIT) { cache.delete(cache.keys().next().value!); }
		cache.set(key, png);
		return png;
	});
}

// Share in-flight reads and retain at most two successful results. Failed opens are retryable.
function assetCache<T>() {
	const cache = new Map<string, {owner?: object; pending: Promise<T | undefined>}>();
	return (key: string, read: () => Promise<T>, owner?: object, failed?: (cause: unknown) => void) => {
		const hit = cache.get(key);
		if (hit && hit.owner === owner) { return hit.pending; }
		if (!hit && cache.size >= 2) { cache.delete(cache.keys().next().value!); }
		const pending = read().catch(err => {
			failed?.(err);
			if (cache.get(key)?.pending === pending) { cache.delete(key); }
			return undefined;
		});
		cache.set(key, {owner, pending});
		return pending;
	};
}

// The asset service runs elsewhere and can hang. An announcement is worth more on time than with its picture.
const ANNOUNCEMENT_BUDGET_MS = 5000;

/** The result if it is ready in time. A late one still fills the cache for the next announcement. */
async function inTime<T>(work: Promise<T>): Promise<T | undefined> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<undefined>(resolve => {
		timer = setTimeout(() => resolve(undefined), ANNOUNCEMENT_BUDGET_MS);
	});
	try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

// A null connection means the optional library is absent or failed. Names still work without artwork.
export function exportedIconLookup(
	directory: string, connection: AssetConnection | null, warn: (text: string) => void,
) {
	const namesFor = assetCache<Map<string, string>>();
	const indices = assetCache<Index | undefined>();
	const layouts = assetCache<EmojiLayout | undefined>();
	const states = new Map<number, State>();
	const unavailable = new ChangedText<number>(warn);
	const damaged = new Map<number, string>();
	let changed = () => {};

	function reportCatalog({id}: IconPack, err: unknown) {
		unavailable.report(id,
			`[Chat Relay] The artwork catalog for mod pack ${id} is unavailable. Reason: ${reasonOf(err)}`);
	}

	/** Log the first image of a catalog that cannot be used. The others usually have the same cause. */
	function reportImage(id: number, {snapshot, revision: current}: Omit<Index, "failed">, state: State,
		image: string, err: unknown) {
		try { snapshot.assertCurrent(); } catch (stale) {
			// The catalog is gone. Unless that is all the error says, it can be the cause.
			if (reasonOf(stale) !== reasonOf(err)) { state.failure = {cause: err}; }
			return;
		}
		if (damaged.get(id) === current) { return; }
		damaged.set(id, current);
		const reason = reasonOf(`${image}, ${reasonOf(err)}`);
		warn(`[Chat Relay] Some artwork for mod pack ${id} is unavailable. Reason: ${reason}`);
	}

	function observe(pack: IconPack, assets: AssetConnection) {
		const id = pack.id;
		let state = states.get(id);
		if (!state) {
			state = {generation: 0};
			states.set(id, state);
		}
		if (!state.stop) {
			const current = state;
			try {
				current.stop = assets.forPack(id).onChange(() => {
					current.generation += 1;
					current.revision = undefined;
					changed();
				});
				current.generation += 1;
				current.revision = undefined;
			} catch (err) {
				reportCatalog(pack, err);
				return undefined;
			}
		}
		return state;
	}

	function revision(pack: IconPack | undefined) {
		if (!pack || pack.isDeleted) { return undefined; }
		return states.get(pack.id)?.revision;
	}

	async function load(pack: IconPack | undefined): Promise<Index | undefined> {
		if (!connection || !pack || pack.isDeleted) { return undefined; }
		const state = observe(pack, connection);
		if (!state) { return undefined; }
		const index = await open(pack, connection, state);
		if (index) {
			unavailable.forget(pack.id);
			state.failure = undefined;
		} else if (state.failure && !pack.isDeleted && states.get(pack.id) === state) {
			// The service withdraws a catalog that it cannot read, so the next attempt finds none and has no error.
			reportCatalog(pack, state.failure.cause);
			state.failure = undefined;
		}
		return index;
	}

	async function open(pack: IconPack, assets: AssetConnection, state: State): Promise<Index | undefined> {
		for (let attempt = 0; attempt < 2; attempt++) {
			const generation = state.generation;
			const cacheKey = JSON.stringify([pack.id, generation]);
			const index = await indices(cacheKey, async () => {
				const snapshot = await assets.forPack(pack.id).snapshot();
				const read = await indexSnapshot(pack, snapshot);
				return read && {
					...read, failed: (category, id, err) => reportImage(pack.id, read, state, `${category} ${id}`, err),
				};
			}, state, cause => { state.failure = {cause}; });
			if (pack.isDeleted || states.get(pack.id) !== state) { return undefined; }
			if (state.generation !== generation) { continue; }
			try { index?.snapshot.assertCurrent(); } catch {
				if (state.generation === generation) {
					state.generation += 1;
					state.revision = undefined;
				}
				continue;
			}
			state.revision = index?.revision;
			return index;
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
			return revision(pack) ?? (await load(pack))?.revision;
		},
		async layout(pack: IconPack | undefined, expected: string) {
			const index = await load(pack);
			const state = pack && states.get(pack.id);
			if (!pack || !state || !index || index.revision !== expected) {
				throw new ValidationError("Export changed");
			}
			const key = JSON.stringify([expected, pack.exportManifest?.assets.locale]);
			const layout = await layouts(key, async () => readLayout(index, pack.id, await itemNames(pack)), index,
				err => reportImage(pack.id, index, state, "icon menu", err));
			try { index.snapshot.assertCurrent(); } catch { throw new ValidationError("Export changed"); }
			if (revision(pack) !== expected) { throw new ValidationError("Export changed"); }
			return layout;
		},
		async catalog(pack: IconPack | undefined, variants: IconRef[] = []): Promise<EmojiCatalog | undefined> {
			const [loaded, names] = await Promise.all([load(pack), itemNames(pack)]);
			if (!loaded) { return undefined; }
			const entries: CatalogTile[] = [];
			const labels = names ?? new Map();
			for (const category of inventory) {
				for (const [id, {row}] of loaded.tiles[category]) {
					const label = itemLabel(labels, category, id);
					entries.push({ref: {category, id}, label, digest: row.digest});
				}
			}
			for (const {category, id, quality} of variants) {
				if (category !== "item" || !quality) { continue; }
				const {ref, digest} = await selected(loaded, {category, id, quality});
				if (!digest) { continue; }
				entries.push({ref, label: itemLabel(labels, category, id), digest});
			}
			if (revision(pack) !== loaded.revision) { throw new ValidationError("Export changed"); }
			const {effects, revision: current} = loaded;
			return entries.length || effects.size ? {entries, effects, revision: current} : undefined;
		},
		async selection(pack: IconPack, refs: IconRef[], expected: string) {
			const loaded = await load(pack);
			if (!loaded || loaded.revision !== expected) { throw new ValidationError("Export changed"); }
			if (refs.some(ref => ref.category === "entity" && loaded.effects.has(ref.id))) {
				throw new ValidationError("Invalid icon reference");
			}
			const result = [];
			for (const ref of refs) {
				try { result.push(await selected(loaded, ref)); } catch (err) {
					loaded.failed(ref.category, ref.id, err);
					result.push(readTile(ref));
				}
			}
			try { loaded.snapshot.assertCurrent(); } catch { throw new ValidationError("Export changed"); }
			if (revision(pack) !== expected) { throw new ValidationError("Export changed"); }
			return result;
		},
		async thumbnails(pack: IconPack | undefined, refs: IconRef[], expected: string, size?: 64) {
			if (!pack || expected !== revision(pack)) { throw new ValidationError("Export changed"); }
			const index = await load(pack);
			if (!index || index.revision !== expected) { throw new ValidationError("Export changed"); }
			const result = await previews(index, refs, size);
			try { index.snapshot.assertCurrent(); } catch { throw new ValidationError("Export changed"); }
			if (revision(pack) !== expected) { throw new ValidationError("Export changed"); }
			return result;
		},
		/** The artwork of an announcement. */
		async icon(pack: IconPack | undefined | (() => IconPack | undefined), category: Category, id: string) {
			const current = () => (typeof pack === "function" ? pack() : pack);
			return inTime((async () => {
				const loaded = await load(current());
				const icon = await encoded(loaded, category, id);
				return loaded?.revision === revision(current()) ? icon : undefined;
			})());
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
