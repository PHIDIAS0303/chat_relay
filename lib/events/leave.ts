import {action, online, presenceWire, user} from "../variables/player.js";
import {notice, playerExample, original, type InstanceEvent} from "./builtin.js";

export const leave = {
	id: "LEAVE", label: "Player leaves", group: "Players", icon: "remove",
	description: "Post who left and the online count.",
	wire: presenceWire,
	binding: notice("player_leaves"),
	variables: {user, online, action},
	template: "**`{user}`** {action} · {online} online",
	requirement: {rule: "content-or-event-field"},
	example: playerExample("Fulgora", "LEAVE", "Ada left the game"),
	original,
	capabilities: {test: "send"},
} as const satisfies InstanceEvent<typeof presenceWire>;
