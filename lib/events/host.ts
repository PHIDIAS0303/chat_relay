import {notice, status, original, type ControllerData} from "./builtin.js";
import type {EventSpec} from "./registry.js";

export const host = {
	id: "HOST", label: "Host connections", group: "Maintenance", icon: "cloud",
	description: "Post connections and disconnections using the Default row.",
	binding: notice("host_connections", "maintenance"),
	variables: {status},
	template: "**HOST {status}**",
	sourceNaming: {
		tokens: ["{instance_name}", "{host_name}"], label: "HOST {status}",
		namedLabel: "HOST {host_name} {status}",
	},
	requirement: {rule: "content-or-event-field"},
	example: {
		source: {kind: "host", hostName: "Example host"},
		data: {status: "CONNECTED", sentence: "**HOST CONNECTED**"},
	},
	original,
	capabilities: {test: "send"},
} as const satisfies EventSpec<ControllerData>;

export type HostEvent = "connect" | "drop" | "resume" | "close";

// Every event is decided here. A dropped connection is still a session that can resume,
// so only the start and the end of one get a line.
export const HOST_NOTICES: Record<HostEvent, string | null> = {
	connect: "CONNECTED",
	drop: null,
	resume: null,
	close: "DISCONNECTED",
};
