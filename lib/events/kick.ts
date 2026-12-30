import {action, online, presenceWire, user} from "../variables/player.js";
import {notice, playerExample, original, type InstanceEvent} from "./builtin.js";

export const kick = {
	id: "KICK", label: "Player kicks", group: "Players", icon: "logout",
	description: "Post who was kicked and the reason given.",
	wire: presenceWire,
	binding: notice("player_kicks"),
	variables: {user, online, action},
	template: "**`{user}`** {action} · {online} online",
	requirement: {rule: "content-or-event-field"},
	example: playerExample("Gleba", "KICK", "Ada was kicked. Reason: Spamming"),
	original,
	capabilities: {test: "send"},
} as const satisfies InstanceEvent<typeof presenceWire>;
