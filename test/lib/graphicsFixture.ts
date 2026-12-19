import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import {PNG} from "pngjs";
import {vi} from "vitest";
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

// Replay the provider's public responses. No second implementation of sheet packing or cropping.
export function replay(icons = fixture.icons): GraphicsReader {
	return {
		listIcons: category => icons.filter(row => row.category === category),
		getIcon(type, name) {
			const row = icons.find(icon => icon.type === type && icon.name === name);
			return row && {width: row.width, height: row.height, png: Buffer.from(row.png, "base64")};
		},
	};
}

export function publishing(reader = replay()) {
	const current = new Map<number, GraphicsSnapshot>([[pack.id, snapshot]]);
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
