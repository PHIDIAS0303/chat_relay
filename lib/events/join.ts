import {action, online, user} from "../variables/player.js";
import {notice, playerExample, original, type BuiltinData} from "./builtin.js";
import type {EventSpec} from "./registry.js";

export const join = {
	id: "JOIN", label: "Player joins", group: "Players", icon: "add",
	description: "Post who joined and the online count.",
	binding: notice("player_joins"),
	variables: {user, online, action},
	template: "**`{user}`** {action} · {online} online",
	requirement: {rule: "content-or-event-field"},
	example: playerExample("Nauvis Hub", "JOIN", "Ada joined the game"),
	original,
	capabilities: {test: "send"},
} as const satisfies EventSpec<BuiltinData>;
