import type {MigrationContext} from "@clusterio/lib";
import {parsePingMode} from "./lib/pings.js";
import {PING_COORDINATES} from "./lib/settings.js";

/** Convert the two-state dashboard setting before Clusterio validates the string enum. */
export default function migrate({hooks}: MigrationContext) {
	hooks.controllerConfig.attach("chat_relay", fields => {
		const value = fields[PING_COORDINATES];
		if (typeof value === "boolean") { fields[PING_COORDINATES] = parsePingMode(value)!; }
		return fields;
	});
}
