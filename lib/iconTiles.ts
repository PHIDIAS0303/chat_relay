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

/** Check the decoded size before pngjs allocates an RGBA buffer. */
export function decodeTile(bytes: Buffer) {
	if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.length > 96 * 1024
		|| bytes.toString("ascii", 12, 16) !== "IHDR" || bytes.readUInt32BE(8) !== 13) {
		throw new Error("Invalid export tile");
	}
	const size = bytes.readUInt32BE(16);
	if (!size || size > 128 || bytes.readUInt32BE(20) !== size) { throw new Error("Unexpected export tile size"); }
	return PNG.sync.read(bytes);
}

/** The digest is independent of PNG encoding and invisible RGB values. Keep legacy 32px keys stable. */
export function pixelDigest(image: PNG) {
	let data = image.data;
	for (let i = 0; i < data.length; i += 4) {
		if (!data[i + 3] && (data[i] || data[i + 1] || data[i + 2])) {
			if (data === image.data) { data = Buffer.from(data); }
			data.fill(0, i, i + 3);
		}
	}
	return createHash("sha256").update(`rgba:${image.width}x${image.height}:`).update(data).digest("hex");
}

// Weight overlapping pixels by coverage and alpha. Integer units of 1/size of a source pixel
// keep boundaries exact even for a 56px item or a badge with a different resolution.
function sample(source: PNG, size: number, left: number, top: number) {
	const span = source.width;
	const rgb = [0, 0, 0];
	let alpha = 0;
	for (let y = Math.floor(top / size); y * size < top + span; y++) {
		const h = Math.min(top + span, (y + 1) * size) - Math.max(top, y * size);
		for (let x = Math.floor(left / size); x * size < left + span; x++) {
			const w = Math.min(left + span, (x + 1) * size) - Math.max(left, x * size);
			const src = (y * span + x) * 4;
			const a = source.data[src + 3] * w * h;
			alpha += a;
			for (let c = 0; c < 3; c++) { rgb[c] += a * source.data[src + c]; }
		}
	}
	return {rgb, alpha};
}

// Place an icon in the lower left of the destination square.
function composite(target: PNG, source: PNG, size: number) {
	const area = source.width ** 2;
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const {rgb, alpha} = sample(source, size, x * source.width, y * source.width);
			if (!alpha) { continue; }
			const dst = ((target.height - size + y) * target.width + x) * 4;
			const behind = target.data[dst + 3] * (1 - alpha / (255 * area));
			const out = alpha / area + behind;
			for (let c = 0; c < 3; c++) {
				target.data[dst + c] = Math.round((rgb[c] / area + behind * target.data[dst + c]) / out);
			}
			target.data[dst + 3] = Math.round(out);
		}
	}
}

export function readTile(ref: IconRef, base?: PNG | string, badge?: PNG | string) {
	if (!base || (ref.quality && !badge)) { return {ref}; }
	if (typeof base === "string") { base = decodeTile(Buffer.from(base, "base64")); }
	let image = base;
	if (ref.quality && badge) {
		if (typeof badge === "string") { badge = decodeTile(Buffer.from(badge, "base64")); }
		image = new PNG({width: base.width, height: base.height});
		image.data.set(base.data);
		composite(image, badge, Math.max(1, Math.floor(base.width / 2)));
	}
	return {ref, digest: pixelDigest(image), image};
}

/** The operator sees the same composite as the upload, at the dashboard's 32px display size. */
export function thumbnail(image: PNG) {
	const small = new PNG({width: 32, height: 32, fill: true});
	composite(small, image, 32);
	return PNG.sync.write(small).toString("base64");
}

/** Use nearest-neighbour scaling to preserve pixel art at Discord's 128px upload size. */
export function uploadPng(tile: PNG) {
	if (tile.width === 128) { return PNG.sync.write(tile); }
	const image = new PNG({width: 128, height: 128});
	for (let y = 0; y < 128; y++) {
		for (let x = 0; x < 128; x++) {
			const source = (Math.floor(y * tile.height / 128) * tile.width + Math.floor(x * tile.width / 128)) * 4;
			image.data.writeUInt32LE(tile.data.readUInt32LE(source), (y * 128 + x) * 4);
		}
	}
	return PNG.sync.write(image);
}
