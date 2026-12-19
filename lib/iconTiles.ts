import {createHash} from "node:crypto";
import {PNG} from "pngjs";
import type {IconPack} from "./iconPack.js";
import type {IconRef} from "./iconRegistry.js";

export function exportKey(pack: IconPack | undefined) {
	const assets = pack?.exportManifest?.assets;
	if (!pack || pack.isDeleted || !assets?.metadata || !assets.spritesheet) { return undefined; }
	return JSON.stringify([pack.id, assets.metadata, assets.spritesheet]);
}

export function emojiName(digest: string) {
	return `cr_${digest.slice(0, 24)}`;
}

/** Only accept tiles decoded by the existing Clusterio export reader. Ignore PNG encoding differences. */
export function readTile(ref: IconRef, encoded: string | undefined) {
	if (!encoded) { return {ref}; }
	const image = PNG.sync.read(Buffer.from(encoded, "base64"));
	if (image.width !== 32 || image.height !== 32) { throw new Error("Unexpected export tile size"); }
	return {ref, digest: pixelDigest(image), image};
}

export function pixelDigest(image: PNG) {
	for (let i = 0; i < image.data.length; i += 4) {
		if (!image.data[i + 3]) { image.data.fill(0, i, i + 3); }
	}
	return createHash("sha256").update("rgba:32x32:").update(image.data).digest("hex");
}

/** Expand the 32px sprite to Discord's 128px upload size without smoothing pixel art. */
export function uploadPng(tile: PNG) {
	const image = new PNG({width: 128, height: 128});
	for (let y = 0; y < 128; y++) {
		for (let x = 0; x < 128; x++) {
			const source = ((y >> 2) * 32 + (x >> 2)) * 4;
			image.data.writeUInt32LE(tile.data.readUInt32LE(source), (y * 128 + x) * 4);
		}
	}
	return PNG.sync.write(image);
}
