import type {ModPack} from "@clusterio/lib";

export const SAMPLE_ACHIEVEMENT_ID = "getting-on-track";
// The third prototype covers infinite levels, including the level 6 sample.
export const SAMPLE_TECHNOLOGY_ID = "mining-productivity-3";
// Keep the base64 preview and the other two sample icons together below 1 MiB.
export const RESEARCH_PNG_BYTES = 512 * 1024;
export const RESEARCH_MAX_SIDE = 2048;
export type IconPack = Pick<ModPack, "id" | "updatedAtMs" | "isDeleted" | "exportManifest"> & {name?: string};
