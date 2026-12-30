import {Type} from "@sinclair/typebox";
import {autosaveFilename, autosaveLine} from "../outbound.js";
import {example, notice, original, type InstanceEvent} from "./builtin.js";

const wire = {filename: Type.String()};

export const autosave = {
	id: "AUTOSAVE", label: "Autosaves", group: "Maintenance", icon: "save",
	description: "Post the filename when an autosave finishes.",
	wire,
	binding: notice("autosaves", "maintenance", false),
	variables: {
		filename: {
			kind: "inlineCode", description: "Save file", missing: "original",
			read: ({data}) => data.filename || undefined,
		},
	},
	template: "Autosave complete · {filename}",
	requirement: {rule: "content-or-event-field"},
	example: example("Gleba", {
		message: autosaveLine("_autosave2.zip"), values: {filename: autosaveFilename("_autosave2.zip")},
	}),
	original,
	capabilities: {test: "send"},
} as const satisfies InstanceEvent<typeof wire>;
