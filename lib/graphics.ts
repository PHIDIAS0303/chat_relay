import type {ControllerPluginContext} from "@clusterio/controller";
import {PNG} from "pngjs";
import {decodeTile} from "./iconTiles.js";

/** Local controller API. Pass snapshots back unchanged. Never read provider paths or import its package. */
export interface GraphicsSnapshot {
	readonly packId: number;
	readonly revision: string;
	readonly fingerprint: string;
}

type Size = {width: number; height: number};
export interface GraphicsReader {
	listIcons(category: string): Iterable<{type: string; name: string}>;
	getIcon(type: string, name: string): (Size & {png: Buffer}) | undefined;
	getPixels?(type: string, name: string): (Size & {data: Buffer}) | undefined;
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

/** Prefer RGBA for large inventories. Validate encoded dimensions before pngjs allocates memory. */
function readImage(reader: GraphicsReader, type: string, name: string) {
	try {
		if (reader.getPixels) {
			const pixels = reader.getPixels(type, name);
			if (!pixels || !validSize(pixels) || !Buffer.isBuffer(pixels.data)
				|| pixels.data.length !== pixels.width * pixels.height * 4) { return undefined; }
			const {width, height, data} = pixels;
			return Object.assign(new PNG(), {width, height, data});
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

/** A chat tag names a category and prototype. Never guess between ambiguous concrete types. */
export function* graphicsIcons(reader: GraphicsReader, category: string) {
	const types = new Map<string, string | undefined>();
	for (const {type, name} of reader.listIcons(category)) {
		if (typeof name !== "string" || !name || name.length > 200 || typeof type !== "string" || !type) { continue; }
		types.set(name, types.has(name) ? undefined : type);
	}
	for (const [name, type] of types) {
		if (type) { yield {name, crop: () => readImage(reader, type, name)}; }
	}
}
