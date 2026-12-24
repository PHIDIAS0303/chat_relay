import type {ControllerPluginContext} from "@clusterio/controller";
import type {AssetSnapshot, InventoryIcon} from "@solarcloud7/clusterio-asset-library";
import {PNG} from "pngjs";
import {assetLibrary, loadError} from "./assetLibrary.js";
import {reasonOf} from "./diagnostics.js";
import {pixelDigest} from "./iconTiles.js";

/** Artwork is optional. Without a connection the relay keeps sending text. */
export async function connectGraphics({controller, plugins, logger}: ControllerPluginContext) {
	if (!assetLibrary) {
		if (loadError) {
			const reason = reasonOf(loadError);
			logger.warn(`[Chat Relay] Asset Library failed to load. Icons are disabled. Reason: ${reason}`);
		}
		return null;
	}
	try {
		return await assetLibrary.AssetLibrary.connect({controller, plugins, logger});
	} catch (err) {
		logger.warn(`[Chat Relay] Asset Library connection failed. Icons are disabled. Reason: ${reasonOf(err)}`);
		return null;
	}
}

/** Read only selected pixels. A bad tile cannot substitute different artwork under an approved digest. */
export async function readImage(snapshot: AssetSnapshot, row: InventoryIcon) {
	const {type, name, source, digest} = row;
	const asset = await snapshot.getIcon({type, name, source});
	if (!asset || asset.source !== source || !Number.isInteger(asset.width)
		|| asset.width < 1 || asset.width > 128 || asset.width !== asset.height) { return undefined; }
	const data = await asset.toRGBA();
	snapshot.assertCurrent();
	if (!Buffer.isBuffer(data) || data.length !== asset.width * asset.height * 4) { return undefined; }
	const image = Object.assign(new PNG(), {width: asset.width, height: asset.height, data});
	return pixelDigest(image) === digest ? image : undefined;
}
