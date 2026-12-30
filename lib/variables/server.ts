import {oneLine} from "../oneLine.js";
import type {Fields, Source, VariableInfo} from "./types.js";

// The legacy editor has source details without a live instance ID.
type SourceInput = {
	readonly source: Extract<Source, {kind: "host"}> | Omit<Extract<Source, {kind: "instance"}>, "id">;
};

export const slot = {
	kind: "fragment", description: "Message", example: "Original message", missing: "literal",
} as const satisfies VariableInfo<"fragment">;

const detail = (value?: string) => (value?.trim() ? oneLine(value) : undefined);

export const server = {
	instance_name: {
		kind: "serverName", description: "Instance name", example: "Nauvis Hub", missing: "unknownText",
		read: ({source}: SourceInput) => oneLine(source.kind === "instance" ? source.instanceName : source.hostName),
	},
	host_name: {
		kind: "serverName", description: "Assigned host", example: "Example host", missing: "unknownText",
		read: ({source}: SourceInput) => oneLine(source.hostName || "Unassigned"),
	},
	instance_version: {
		kind: "text", description: "Factorio version", example: "2.0.77", missing: "unknownText",
		read: ({source}: SourceInput) => detail(source.kind === "instance" ? source.version : undefined),
	},
	instance_port: {
		kind: "number", description: "Game port", example: "34200", grouping: false, missing: "unknownText",
		read: ({source}: SourceInput) => (source.kind === "instance" ? source.port || undefined : undefined),
	},
	instance_whitelist: {
		kind: "text", description: "Whitelist mode", example: "Whitelist Only", missing: "unknownText",
		read: ({source}: SourceInput) => {
			if (source.kind !== "instance" || typeof source.whitelist !== "boolean") { return undefined; }
			return source.whitelist ? "Whitelist Only" : "Open";
		},
	},
	instance_modpack: {
		kind: "text", description: "Mod pack", example: "Vanilla Plus", missing: "unknownText",
		read: ({source}: SourceInput) => detail(source.kind === "instance" ? source.modPack : undefined),
	},
} satisfies Fields<unknown>;
