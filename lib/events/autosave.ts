import {autosaveFilename, autosaveLine} from "../outbound.js";
import {example, notice, original, type BuiltinData} from "./builtin.js";
import type {EventSpec} from "./registry.js";

export const autosave = {
	id: "AUTOSAVE", label: "Autosaves", group: "Maintenance", icon: "save",
	description: "Post the filename when an autosave finishes.",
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
} as const satisfies EventSpec<BuiltinData>;
