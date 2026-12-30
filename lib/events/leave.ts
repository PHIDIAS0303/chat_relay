import {action, online, user} from "../variables/player.js";
import {notice, playerExample, original, type BuiltinData} from "./builtin.js";
import type {EventSpec} from "./registry.js";

export const leave = {
	id: "LEAVE", label: "Player leaves", group: "Players", icon: "remove",
	description: "Post who left and the online count.",
	binding: notice("player_leaves"),
	variables: {user, online, action},
	template: "**`{user}`** {action} · {online} online",
	requirement: {rule: "content-or-event-field"},
	example: playerExample("Fulgora", "LEAVE", "Ada left the game"),
	original,
	capabilities: {test: "send"},
} as const satisfies EventSpec<BuiltinData>;
