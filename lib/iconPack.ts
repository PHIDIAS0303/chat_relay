import type {ModPack} from "@clusterio/lib";

export const SAMPLE_ACHIEVEMENT_ID = "getting-on-track";
// The third prototype covers infinite levels, including the level 6 sample.
export const SAMPLE_TECHNOLOGY_ID = "mining-productivity-3";
export type IconPack = Pick<ModPack, "id" | "updatedAtMs" | "isDeleted" | "exportManifest"> & {name?: string};
