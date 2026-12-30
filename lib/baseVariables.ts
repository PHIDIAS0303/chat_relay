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
	/** The value of a variable that a plugin offers, by its full name. */
	shared?: (name: string) => string | undefined;
}

/** What is known about the source of any message. */
export interface BaseContext {
	instanceName: string;
	hostName?: string;
	instance?: InstanceDetails | null;
}

interface BaseVariable {
	readonly example: string;
	/** Plain text for the renderer to escape. The message and the clocks have none, because it fills them in itself. */
	readonly text?: (context: BaseContext) => string;
}

// Preserve the existing editor and MessageTemplate view while both render paths are in use.
const base = new Map<string, BaseVariable>([["content", {example: slot.example}]]);
for (const [name, {example, read}] of Object.entries(server)) {
	base.set(name, {
		example,
		text: ({instanceName, hostName, instance}) => String(read({
			source: {
				kind: "instance", instanceName, hostName, version: instance?.version, port: instance?.port,
				whitelist: instance?.whitelist, modPack: instance?.modPack,
			},
		}) ?? "Unknown"),
	});
}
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
