import type {ModPack} from "@clusterio/lib";

export const SAMPLE_ACHIEVEMENT_ID = "getting-on-track";
// The third prototype covers infinite levels, including the level 6 sample.
export const SAMPLE_TECHNOLOGY_ID = "mining-productivity-3";
export type IconPack = Pick<ModPack, "id" | "updatedAtMs" | "isDeleted" | "exportManifest"> & {name?: string};

/** An unscoped preview follows Surface Export's default, then most recently updated export. */
export function previewPack<T extends IconPack>(preferred: T | undefined, packs: Iterable<T>,
	hasExport = (pack: T) => Boolean(!pack.isDeleted && pack.exportManifest?.assets.metadata
		&& pack.exportManifest.assets.spritesheet)): T | undefined {
	if (preferred && hasExport(preferred)) { return preferred; }
	let latest: T | undefined;
	for (const pack of packs) {
		if (!hasExport(pack)) { continue; }
		if (!latest || pack.updatedAtMs > latest.updatedAtMs
			|| (pack.updatedAtMs === latest.updatedAtMs && pack.id > latest.id)) {
			latest = pack;
		}
	}
	return latest;
}
