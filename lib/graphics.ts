import type {ControllerPluginContext} from "@clusterio/controller";
import {PNG} from "pngjs";
import {isIconName, uniqueIcons, type IconName, type InventoryIcon, type Pixels} from "#graphics-core";
import {decodeTile} from "./iconTiles.js";

/** Local controller API. Pass snapshots back unchanged. Never read provider paths or import its package. */
export interface GraphicsSnapshot {
	readonly packId: number;
	readonly revision: string;
	readonly fingerprint: string;
}

type Size = {width: number; height: number};
export interface GraphicsReader {
	listIcons(category: string): Iterable<IconName>;
	inventoryV1?(categories: readonly string[]): InventoryIcon[];
	getIcon(type: string, name: string): (Size & {png: Buffer}) | undefined;
	getPixels?(type: string, name: string): Pixels | undefined;
}

export interface GraphicsProvider {
	catalog(packId: number): GraphicsSnapshot | undefined;
	openReader(snapshot: GraphicsSnapshot): Promise<GraphicsReader>;
	onCatalogPublished?(listener: (snapshot: GraphicsSnapshot) => void): () => void;
}

export async function optionalGraphics(plugins: ControllerPluginContext["plugins"], warn: (text: string) => void) {
	try {
		if (!plugins?.checkEnabled("graphics")) { return undefined; }
		const api = await plugins.waitFor<GraphicsProvider>("graphics");
		if (api && typeof api.catalog === "function" && typeof api.openReader === "function") { return api; }
	} catch {
		// An optional provider must not prevent the relay from starting.
	}
	warn("[Chat Relay] Graphics is unavailable or incompatible. Using ordinary Clusterio exports.");
	return undefined;
}

/** The periodic inventory scan still runs if events are unavailable. Publication never starts a sync. */
export function watchGraphics(provider: GraphicsProvider | undefined, changed: () => void,
	signal: AbortSignal, warn: (text: string) => void) {
	if (!provider?.onCatalogPublished || signal.aborted) { return; }
	try {
		const stop = provider.onCatalogPublished(changed);
		signal.addEventListener("abort", () => {
			try { stop(); } catch { warn("[Chat Relay] Could not unsubscribe from Graphics."); }
		}, {once: true});
	} catch {
		warn("[Chat Relay] Graphics notifications unavailable. Using periodic inventory checks.");
	}
}

export function graphicsSnapshot(provider: GraphicsProvider | undefined, packId: number) {
	try {
		const current = provider?.catalog(packId);
		if (current?.packId === packId && typeof current.revision === "string" && current.revision
			&& typeof current.fingerprint === "string" && /^[a-f0-9]{64}$/.test(current.fingerprint)) {
			return current;
		}
	} catch {
		// An unavailable pack can still have its own ordinary export.
	}
	return undefined;
}

function validSize({width, height}: Size) {
	return Number.isInteger(width) && width > 0 && width <= 128 && width === height;
}

export function asImage({width, height, data}: Pixels) {
	return Object.assign(new PNG(), {width, height, data});
}

/** Prefer RGBA for large inventories. Validate encoded dimensions before pngjs allocates memory. */
function readImage(reader: GraphicsReader, type: string, name: string) {
	try {
		if (reader.getPixels) {
			const pixels = reader.getPixels(type, name);
			if (!pixels || !validSize(pixels) || !Buffer.isBuffer(pixels.data)
				|| pixels.data.length !== pixels.width * pixels.height * 4) { return undefined; }
			return asImage(pixels);
		}
		const icon = reader.getIcon(type, name);
		if (!icon || !validSize(icon)) { return undefined; }
		const image = decodeTile(icon.png);
		if (image.width === icon.width) { return image; }
	} catch {
		// Keep a broken icon isolated from the rest of the catalog.
	}
	return undefined;
}

/** Request one publication-checked inventory. Older readers supply names and pixels separately. */
export function* graphicsIcons<T extends string>(reader: GraphicsReader, categories: readonly T[]) {
	if (reader.inventoryV1) {
		const rows = reader.inventoryV1(categories);
		if (!Array.isArray(rows)) { throw new Error("Invalid Graphics inventory"); }
		for (const row of rows) {
			const category = categories.find(key => key === row?.category);
			if (!category || !isIconName(row) || typeof row.digest !== "string" || !/^[a-f0-9]{64}$/.test(row.digest)) {
				throw new Error("Invalid Graphics inventory entry");
			}
			const {name, type, digest} = row;
			yield {category, name, digest, crop: () => readImage(reader, type, name)};
		}
		return;
	}
	for (const category of categories) {
		for (const {type, name} of uniqueIcons(reader.listIcons(category))) {
			yield {category, name, digest: undefined, crop: () => readImage(reader, type, name)};
		}
	}
}
