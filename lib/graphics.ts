import type {ControllerPluginContext} from "@clusterio/controller";
import {AssetLibrary, type AssetSnapshot, type InventoryIcon} from "@solarcloud7/clusterio-asset-library";
import {PNG} from "pngjs";
import {pixelDigest} from "./iconTiles.js";

export function connectGraphics({controller, plugins, logger}: ControllerPluginContext) {
	return AssetLibrary.connect({controller, plugins, logger});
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
