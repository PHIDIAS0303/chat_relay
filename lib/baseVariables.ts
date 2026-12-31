import type {Catalog} from "./events/catalog.js";
import {clocks} from "./variables/clocks.js";
import {server, slot} from "./variables/server.js";

export interface InstanceDetails {
	id?: number;
	catalog?: Catalog;
	examples?: Readonly<Record<string, string>>;
	version?: string;
	port?: number | null;
	whitelist?: boolean;
	modPack?: string;
}

interface BaseVariable {
	readonly example: string;
}

// The editor needs only the names and plain examples. Readers belong to the render context.
const base = new Map<string, BaseVariable>([["content", {example: slot.example}]]);
for (const [name, {example}] of Object.entries(server)) { base.set(name, {example}); }
export const BASE_FIELDS = [...base.keys()];
const aliases = new Set<string>();
for (const [name, clock] of Object.entries(clocks)) {
	base.set(name, {example: clock.example});
	if ("aliases" in clock) {
		for (const alias of clock.aliases) { aliases.add(alias); }
	}
}
export const BASE_VARIABLES: ReadonlyMap<string, BaseVariable> = base;
export const isBaseVariable = (name: string) => base.has(name) || aliases.has(name);
