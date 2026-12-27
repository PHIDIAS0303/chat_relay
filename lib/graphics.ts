import type {ControllerPluginContext} from "@clusterio/controller";
import type {AssetImage, AssetSnapshot, InventoryIcon} from "@solarcloud7/clusterio-asset-library";
import {PNG} from "pngjs";
import {assetLibrary, loadError} from "./assetLibrary.js";
import {reasonOf} from "./diagnostics.js";
import {pixelDigest} from "./iconTiles.js";
import {RESEARCH_MAX_SIDE, RESEARCH_PNG_BYTES} from "./iconPack.js";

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
	const {type, name, source} = row;
	return checkedPixels(snapshot, row, await snapshot.getIcon({type, name, source}));
}

async function checkedPixels(snapshot: AssetSnapshot, {source, digest}: InventoryIcon, asset?: AssetImage) {
	if (!asset || asset.source !== source || !Number.isInteger(asset.width)
		|| asset.width < 1 || asset.width > 128 || asset.width !== asset.height) { return undefined; }
	const data = await asset.toRGBA();
	snapshot.assertCurrent();
	if (!Buffer.isBuffer(data) || data.length !== asset.width * asset.height * 4) { return undefined; }
	const image = Object.assign(new PNG(), {width: asset.width, height: asset.height, data});
	return pixelDigest(image) === digest ? image : undefined;
}

// Technology badges can extend beyond the base sprite. Verify the actual PNG
// against the native digest, leaving the inventory's capped approval untouched.
export async function nativeResearch(snapshot: AssetSnapshot, row: InventoryIcon) {
	const {type, name, source} = row;
	let asset;
	try {
		asset = await snapshot.getNativeIcon?.({type, name});
	} catch (err) {
		if (err instanceof Error && "code" in err && err.code === "INCOMPATIBLE_SERVICE") { return undefined; }
		throw err;
	}
	if (!asset) { return undefined; }
	const {width, height} = asset;
	if (asset.source !== source || !Number.isInteger(width) || width < 1 || width > RESEARCH_MAX_SIDE
		|| width !== height) { throw new Error("Invalid native technology image"); }
	const png = await asset.toPNG();
	snapshot.assertCurrent();
	if (!Buffer.isBuffer(png) || png.length < 33 || png.length > RESEARCH_PNG_BYTES
		|| png.readBigUInt64BE(0) !== 0x89504e470d0a1a0an || png.toString("latin1", 12, 16) !== "IHDR"
		|| png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height
		|| pixelDigest(PNG.sync.read(png)) !== asset.digest) {
		throw new Error("Invalid native technology PNG or digest");
	}
	return png.toString("base64");
}

export async function readImages(snapshot: AssetSnapshot, rows: InventoryIcon[],
	failed: (row: InventoryIcon, error: unknown) => void) {
	const pixels = new Map<InventoryIcon, PNG>();
	if (!rows.length) { return pixels; }
	let batch;
	if (snapshot.getIcons) {
		try {
			batch = await snapshot.getIcons(rows.map(({type, name, source}) => ({type, name, source})));
			if (batch.length !== rows.length) { throw new Error("Unexpected icon count"); }
		} catch (err) {
			failed(rows[0], err);
			return pixels;
		}
	}
	for (const [i, row] of rows.entries()) {
		try {
			const image = batch ? await checkedPixels(snapshot, row, batch[i]) : await readImage(snapshot, row);
			if (image) { pixels.set(row, image); } else { failed(row, "unexpected image"); }
		} catch (err) {
			failed(row, err);
		}
	}
	return pixels;
}
