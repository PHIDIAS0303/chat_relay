import {escapeMarkup} from "./markup.js";

export interface InstanceDetails {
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
	/** Markup-safe text. The message and the clocks have none, because the renderer fills them in itself. */
	readonly text?: (context: BaseContext) => string;
}

const detail = (value?: string) => escapeMarkup(value?.trim() || "Unknown");

/**
 * The variables of every template, for chat, built-in events and other plugins alike. The renderer,
 * the editor and its examples read this list, so a new variable is one entry here.
 */
const LIST = {
	content: {example: "Original message"},
	instance_name: {example: "Nauvis Hub", text: ({instanceName}) => instanceName},
	host_name: {example: "Example host", text: ({hostName}) => escapeMarkup(hostName || "Unassigned")},
	instance_version: {example: "2.0.77", text: ({instance}) => detail(instance?.version)},
	instance_port: {example: "34200", text: ({instance}) => detail(instance?.port ? String(instance.port) : "")},
	instance_whitelist: {
		example: "Whitelist Only",
		text: ({instance}) => {
			if (typeof instance?.whitelist !== "boolean") { return detail(); }
			return instance.whitelist ? "Whitelist Only" : "Open";
		},
	},
	instance_modpack: {example: "Vanilla Plus", text: ({instance}) => detail(instance?.modPack)},
	datetime: {example: "Discord time"},
	utctime: {example: "UTC time"},
} satisfies Record<string, BaseVariable>;

export const BASE_VARIABLES: ReadonlyMap<string, BaseVariable> = new Map(Object.entries(LIST));
/** Without the clocks, which can also name a style: `{datetime:R}`. */
export const BASE_FIELDS = [...BASE_VARIABLES.keys()].filter(name => name !== "datetime" && name !== "utctime");

const clocks = new Set(["utc", "servertime"]);
/** Names that mean the same everywhere, including the older spellings of a clock. */
export const isBaseVariable = (name: string) => BASE_VARIABLES.has(name) || clocks.has(name);
