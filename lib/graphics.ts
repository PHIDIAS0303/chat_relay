import {createHash} from "node:crypto";
import {readFile, stat} from "node:fs/promises";
import {join} from "node:path";
import type {ControllerPluginContext} from "@clusterio/controller";
import {AssetLibrary, type AssetSnapshot, type InventoryIcon} from "@solarcloud7/clusterio-asset-library";
import {PNG} from "pngjs";
import type {IconPack} from "./iconPack.js";
import {pixelDigest} from "./iconTiles.js";

export async function connectGraphics({controller, plugins, logger}: ControllerPluginContext) {
	try {
		return await AssetLibrary.connect({controller, plugins});
	} catch {
		logger.warn("[Chat Relay] Asset connection unavailable. Using ordinary Clusterio exports.");
		// Keep standard checksums and decoding in the library even without plugin hooks.
		const {modPacks, instances, config} = controller;
		return AssetLibrary.connect({controller: {modPacks, instances, config}});
	}
}

export function standardFiles(pack: IconPack) {
	const assets = pack.exportManifest?.assets;
	if (!pack.isDeleted && assets && /^metadata\.[a-f0-9]{40}\.json$/.test(assets.metadata)
		&& /^spritesheet\.[a-f0-9]{40}\.png$/.test(assets.spritesheet)) { return assets; }
}

/** A provider failure may fall back only to this pack's own verified standard pair. */
export async function standardSnapshot(directory: string, pack: IconPack, verify: boolean) {
	const files = standardFiles(pack);
	if (!files) { return undefined; }
	async function read(name: string, maxMiB: number) {
		const path = join(directory, name);
		if (verify) {
			const info = await stat(path);
			if (!info.isFile() || info.size > maxMiB * 1024 ** 2) { throw new Error("Invalid standard asset length"); }
		}
		const bytes = await readFile(path);
		if (verify && createHash("sha1").update(bytes).digest("hex") !== name.split(".")[1]) {
			throw new Error("Invalid standard export");
		}
		return bytes;
	}
	const [data, spritesheet] = await Promise.all([read(files.metadata, 32), read(files.spritesheet, 80)]);
	const metadata = JSON.parse(data.toString());
	return (await AssetLibrary.openStandard({metadata, spritesheet, tolerant: true})).snapshot();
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
