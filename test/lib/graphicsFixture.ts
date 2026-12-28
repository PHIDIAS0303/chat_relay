import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {hash} from "node:crypto";
import {
	AssetLibrary, pixelDigestV1, type AssetConnection, type AssetImage, type AssetService, type AssetSnapshot,
	type IconQuery,
} from "@solarcloud7/clusterio-asset-library";
import {PNG} from "pngjs";
import {onTestFinished, vi} from "vitest";
import fixture from "../fixtures/chat-relay-v1.json" with {type: "json"};
import type {IconPack} from "../../lib/iconPack.js";

const {packId, revision} = fixture;
const digest = (data: Buffer) => hash("sha256", data);
export const pack: IconPack = {
	id: packId, isDeleted: false, updatedAtMs: 1,
	exportManifest: {assets: {
		locale: `locale.${"c".repeat(40)}.json`,
	}},
};
export const plate = {category: "item", id: "iron-plate"} as const;
export const variant = {...plate, quality: "legendary"};
export const planet = {category: "space-location", id: "nauvis"} as const;
export const decode = (data: string) => PNG.sync.read(Buffer.from(data, "base64"));

export async function writeLocale(directory: string) {
	const file = pack.exportManifest!.assets.locale;
	await writeFile(join(directory, file), JSON.stringify([["item-name.iron-plate", "Iron plate"]]));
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

// Controllable public snapshots for publication races and malformed output.
export function replay(icons = fixture.icons) {
	const rows = icons.map(({category, type, name, png}) => ({
		category, type, name, source: "enhanced" as const, digest: pixelDigestV1(decode(png)),
	}));
	return {
		identity: fixture.fingerprint,
		assertCurrent() {},
		getIcon: vi.fn(async (query: IconQuery): Promise<AssetImage | undefined> => {
			const row = icons.find(i => i.name === query.name && i.type === query.type);
			if (!row) { return undefined; }
			const {width, height, png} = row;
			return {
				width, height, source: "enhanced",
				toRGBA: async () => decode(png).data, toPNG: async () => Buffer.from(png, "base64"),
			};
		}),
		getInventory: vi.fn(async (groups: readonly string[]) => rows.filter(row => groups.includes(row.category))),
		getSignalIcon: async () => undefined,
		listIcons: vi.fn(async () => rows),
	} satisfies AssetSnapshot;
}

export function publishing(initial: AssetSnapshot = replay(), ids: number[] = [pack.id]) {
	let current: AssetSnapshot | undefined = initial;
	let generation = 0;
	const listeners = new Set<() => void>();
	const open = vi.fn(async () => {
		if (!current) { throw new Error("Unavailable"); }
		return current;
	});
	const provider: AssetConnection = {
		principal() { return this.forPack(pack.id); },
		forInstance: () => { throw new Error("Expected a pack-scoped request"); },
		forPack(id) {
			return {
				...initial,
				onChange(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				async snapshot() {
					const epoch = generation;
					// The library has no artwork for another pack, and no error either.
					const reader = ids.includes(id) ? await open() : replay([]);
					return {
						...reader, identity: `${id}/${reader.identity}/${epoch}`,
						assertCurrent() {
							reader.assertCurrent();
							if (epoch !== generation) { throw new Error("Stale"); }
						},
					};
				},
			};
		},
		close: vi.fn(async () => {}),
	};
	return {
		provider, open, listeners,
		publish(reader?: AssetSnapshot) {
			current = reader;
			generation += 1;
			for (const listener of listeners) { listener(); }
		},
	};
}

/** Connect the plugin to this provider. The library promises its whole service, of which the plugin reads one part. */
export const connectTo = (provider: AssetConnection) => (
	vi.spyOn(AssetLibrary, "connect").mockResolvedValue(provider as AssetConnection & AssetService)
);

const TILES = {
	item: ["iron-plate", "copper-plate"], achievement: ["getting-on-track"], technology: ["mining-productivity-3"],
};

/** A published catalog for pack 42 in which every prototype has a color of its own. */
export function artwork() {
	let color = 0;
	const icons = Object.entries(TILES).flatMap(([category, names]) => names.map(name => {
		const image = new PNG({width: 32, height: 32, fill: true});
		color += 1;
		image.data.writeUInt32BE(0x112233ff * color >>> 0, 0);
		return {
			category, type: category, name, width: 32, height: 32, png: PNG.sync.write(image).toString("base64"),
		};
	}));
	return publishing(replay(icons as typeof fixture.icons)).provider;
}
