import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {digest} from "@solarcloud7/graphics-catalog";
import {PNG} from "pngjs";
import {onTestFinished, vi} from "vitest";
import fixture from "../fixtures/chat-relay-v1.json" with {type: "json"};
import type {GraphicsProvider, GraphicsReader, GraphicsSnapshot} from "../../lib/graphics.js";
import type {IconPack} from "../../lib/iconPack.js";

const {packId, revision, fingerprint} = fixture;
export const snapshot = {packId, revision, fingerprint, directory: "private/graphics/catalog"};
export const pack: IconPack = {
	id: packId, isDeleted: false, updatedAtMs: 1,
	exportManifest: {assets: {
		metadata: `metadata.${"a".repeat(40)}.json`,
		spritesheet: `spritesheet.${"b".repeat(40)}.png`,
		locale: `locale.${"c".repeat(40)}.json`,
	}},
};
export const plate = {category: "item", id: "iron-plate"} as const;
export const variant = {...plate, quality: "legendary"};
export const planet = {category: "space-location", id: "nauvis"} as const;
export const decode = (data: string) => PNG.sync.read(Buffer.from(data, "base64"));

export async function writeLegacy(directory: string) {
	const {metadata, spritesheet, locale} = pack.exportManifest!.assets;
	await Promise.all([
		writeFile(join(directory, metadata), JSON.stringify(fixture.legacy.metadata)),
		writeFile(join(directory, spritesheet), Buffer.from(fixture.legacy.png, "base64")),
		writeFile(join(directory, locale), JSON.stringify(Object.entries(fixture.legacy.locale))),
	]);
}

// Each exported PNG is already a sheet with a single tile. Only the provider needs to pack sprites.
export async function writeCatalog(icons = fixture.icons) {
	const directory = await mkdtemp(join(tmpdir(), "chat-relay-catalog-"));
	onTestFinished(() => rm(directory, {recursive: true, force: true}));
	const sheets = [];
	const entries = [];
	for (const {category, type, name, width, height, png} of icons) {
		const bytes = Buffer.from(png, "base64");
		const sha256 = digest(bytes);
		await writeFile(join(directory, `${sha256}.png`), bytes);
		entries.push({category, type, name, sheet: sheets.length, x: 0, y: 0, size: width});
		sheets.push({sha256, bytes: bytes.length, width, height});
	}
	const index = Buffer.from(JSON.stringify({schema: fixture.schema, packId, revision, entries, sheets}));
	await writeFile(join(directory, "catalog.json"), index);
	return {packId, revision, directory, fingerprint: digest(index)};
}

// Replay older readers and allow tests to inject bad or changing responses.
export function replay(icons = fixture.icons): GraphicsReader {
	return {
		listIcons: category => icons.filter(row => row.category === category),
		getIcon(type, name) {
			const row = icons.find(icon => icon.type === type && icon.name === name);
			return row && {width: row.width, height: row.height, png: Buffer.from(row.png, "base64")};
		},
	};
}

export function publishing(reader = replay(), initial: GraphicsSnapshot = snapshot) {
	const current = new Map<number, GraphicsSnapshot>([[pack.id, initial]]);
	const listeners = new Set<(s: GraphicsSnapshot) => void>();
	const openReader = vi.fn(async (_scope: GraphicsSnapshot) => reader);
	const provider: GraphicsProvider = {
		catalog: id => current.get(id),
		openReader,
		onCatalogPublished(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
	return {
		provider, current, openReader, listeners,
		publish(scope: GraphicsSnapshot) {
			current.set(scope.packId, scope);
			for (const listener of listeners) { listener(scope); }
		},
	};
}
