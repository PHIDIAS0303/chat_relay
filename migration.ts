import type {MigrationContext} from "@clusterio/lib";
import {PLUGIN_TEMPLATES, recoverTemplates} from "./lib/pluginTemplates.js";
import {parsePingMode} from "./lib/pings.js";
import {PING_COORDINATES} from "./lib/settings.js";
import {PLUGIN_NOTIFICATIONS, storedChoices} from "./lib/pluginSettings.js";

/** Clusterio validates all fields on a staged write, including unrelated saved fields. */
export default function migrate({hooks, logger}: MigrationContext) {
	hooks.controllerConfig.attach("chat_relay", fields => {
		const value = fields[PING_COORDINATES];
		// See docs/compatibility.md.
		if (typeof value === "boolean") { fields[PING_COORDINATES] = parsePingMode(value)!; }
		if (Object.hasOwn(fields, PLUGIN_NOTIFICATIONS)) {
			fields[PLUGIN_NOTIFICATIONS] = storedChoices(fields[PLUGIN_NOTIFICATIONS]);
		}
		if (Object.hasOwn(fields, PLUGIN_TEMPLATES)) {
			const saved = fields[PLUGIN_TEMPLATES];
			const {kept, problems} = recoverTemplates(saved);
			for (const problem of problems) { logger.warn(`[Chat Relay] ${problem}`); }
			// Clusterio ignores a saved value that is not text, such as an object typed into the file.
			if (problems.length || typeof saved !== "string") {
				fields[PLUGIN_TEMPLATES] = Object.keys(kept).length ? JSON.stringify(kept) : null;
			}
		}
		return fields;
	});
}
