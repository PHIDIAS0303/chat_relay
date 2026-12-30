import {inlineCode, phrase, plainText} from "../variables/format.js";
import {deathLine} from "../outbound.js";
import {user} from "../variables/player.js";
import {example, notice, original, type BuiltinData} from "./builtin.js";
import type {EventSpec} from "./registry.js";

export const death = {
	id: "DEATH", label: "Player deaths", group: "Players", icon: "minus",
	description: "Show who died and the cause when known. Requires save patching.",
	binding: notice("player_deaths"),
	variables: {
		user,
		cause: {kind: "text", description: "Cause", missing: "original", read: ({data}) => data.cause || undefined},
		death_action: {
			kind: "fragment", description: "Death action", missing: "original",
			read: ({data}) => {
				if (!data.player) { return undefined; }
				if (!data.cause) { return plainText("died"); }
				return phrase(plainText("was killed by "), data.killedByPlayer
					? inlineCode(data.cause) : plainText(data.cause));
			},
		},
	},
	template: "**`{user}`** {death_action}. 💀",
	requirement: {rule: "content-or-event-field"},
	example: example("Nauvis Hub", deathLine("Ada", "big-biter")),
	original,
	capabilities: {test: "send"},
} as const satisfies EventSpec<BuiltinData>;
