import {action, online, presenceWire, user} from "../variables/player.js";
import {notice, playerExample, original, type InstanceEvent} from "./builtin.js";

export const join = {
	id: "JOIN", label: "Player joins", group: "Players", icon: "add",
	description: "Post who joined and the online count.",
	wire: presenceWire,
	binding: notice("player_joins"),
	variables: {user, online, action},
	template: "**`{user}`** {action} · {online} online",
	requirement: {rule: "content-or-event-field"},
	example: playerExample("Nauvis Hub", "JOIN", "Ada joined the game"),
	original,
	capabilities: {test: "send"},
} as const satisfies InstanceEvent<typeof presenceWire>;
