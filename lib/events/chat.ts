import {user} from "../variables/player.js";
import {playerExample, original, type BuiltinData} from "./builtin.js";
import type {EventSpec} from "./registry.js";

export const chat = {
	id: "CHAT", label: "Player chat", group: "Players", icon: "message",
	description: "Post chat from the game.",
	binding: {
		type: "chat", field: "chat_relay.player_chat_template",
		direction: "chat_relay.factorio_to_discord",
	},
	variables: {user: {...user, example: "Ada"}},
	template: "**`{user}`**: {content}",
	requirement: {rule: "one-of", names: ["content"]},
	example: playerExample("Nauvis Hub", "CHAT", "Ada: Copper is running low [gps=-23.5,18,nauvis]"),
	original,
	capabilities: {
		test: "preview", presentation: {media: "map"},
		help: "Applies to chat and /shout. Use {user} to separate the sender from the chat text.",
	},
} as const satisfies EventSpec<BuiltinData>;
