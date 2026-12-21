import type {ModPack} from "@clusterio/lib";

export const SAMPLE_ACHIEVEMENT_ID = "getting-on-track";
// The third prototype covers infinite levels, including the level 6 sample.
export const SAMPLE_TECHNOLOGY_ID = "mining-productivity-3";
export type IconPack = Pick<ModPack, "id" | "updatedAtMs" | "isDeleted" | "exportManifest"> & {name?: string};

/** The dashboard offers all exports, regardless of whether any instance currently uses them. */
export function availableIconPacks<T extends IconPack>(preferredId: number | null, packs: Iterable<T>,
	hasExport: (pack: T) => boolean) {
	return [...packs].filter(pack => !pack.isDeleted && hasExport(pack)).sort((a, b) => (
		Number(b.id === preferredId) - Number(a.id === preferredId) || b.updatedAtMs - a.updatedAtMs || b.id - a.id
	));
}

/** An unscoped preview follows Surface Export's default, then most recently updated export. */
export function previewPack<T extends IconPack>(preferred: T | undefined, packs: Iterable<T>,
	hasExport = (pack: T) => Boolean(!pack.isDeleted && pack.exportManifest?.assets.metadata
		&& pack.exportManifest.assets.spritesheet)): T | undefined {
	if (preferred && !preferred.isDeleted && hasExport(preferred)) { return preferred; }
	return availableIconPacks(null, packs, hasExport)[0];
}
