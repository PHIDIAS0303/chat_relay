import type {MigrationContext} from "@clusterio/lib";
import {PLUGIN_TEMPLATES, pluginTemplates} from "./lib/pluginTemplates.js";
import {parsePingMode} from "./lib/pings.js";
import {PING_COORDINATES} from "./lib/settings.js";
import {PLUGIN_NOTIFICATIONS, storedChoices} from "./lib/pluginSettings.js";

/** Clusterio validates all fields on a staged write, including unrelated saved fields. */
export default function migrate({hooks}: MigrationContext) {
	hooks.controllerConfig.attach("chat_relay", fields => {
		const value = fields[PING_COORDINATES];
		// See docs/compatibility.md.
		if (typeof value === "boolean") { fields[PING_COORDINATES] = parsePingMode(value)!; }
		if (Object.hasOwn(fields, PLUGIN_NOTIFICATIONS)) {
			fields[PLUGIN_NOTIFICATIONS] = storedChoices(fields[PLUGIN_NOTIFICATIONS]);
		}
		if (Object.hasOwn(fields, PLUGIN_TEMPLATES)) {
			try { pluginTemplates(fields[PLUGIN_TEMPLATES]); } catch { fields[PLUGIN_TEMPLATES] = null; }
		}
		return fields;
	});
}
