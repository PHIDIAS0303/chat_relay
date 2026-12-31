import type * as lib from "@clusterio/lib";
import {example, notice, status, original, type ControllerData} from "./builtin.js";
import type {EventSpec} from "./registry.js";

export const instance = {
	id: "INSTANCE", label: "Instance status", group: "Maintenance", icon: "database",
	description: "Post starts, stops and failed starts.",
	binding: notice("instance_status", "maintenance"),
	variables: {status},
	template: "**INSTANCE {status}**",
	sourceNaming: {
		tokens: ["{instance_name}"], label: "INSTANCE {status}",
		namedLabel: "INSTANCE {instance_name} {status}",
	},
	requirement: {rule: "content-or-event-field"},
	example: example("Vulcanus", {message: "**INSTANCE STARTED**", values: {status: "STARTED"}}),
	original,
	capabilities: {test: "send"},
} as const satisfies EventSpec<ControllerData>;

type StatusChange = `${lib.InstanceStatus}:${lib.InstanceStatus}`;

// Status changes worth a line. A controller or host restart moves instances through
// `unknown`, which is deliberately not here.
export const INSTANCE_NOTICES: Partial<Record<StatusChange, string>> = {
	"starting:running": "STARTED",
	"starting:stopped": "FAILED TO START",
	"stopping:stopped": "STOPPED",
	// A crash and `instance kill` are the same status change, so the line claims neither.
	"running:stopped": "STOPPED WITHOUT SHUTTING DOWN",
};
