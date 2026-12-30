import {escapeLineStart} from "../markup.js";
import {CHAT_PREFIX} from "../outbound.js";
import {playerWire, user} from "../variables/player.js";
import {playerExample, original, type InstanceEvent} from "./builtin.js";

/** Split after item and GPS processing. Only the legacy content slot depends on the chosen wording. */
export function chatParts(line: string, body?: string) {
	const sender = body && CHAT_PREFIX.exec(line);
	if (!sender) { return; }
	const chatText = escapeLineStart(line.slice(sender[0].length));
	return {content: body.includes("{user}") ? chatText : line, values: {player: sender[1], chatText}};
}

export const chat = {
	id: "CHAT", label: "Player chat", group: "Players", icon: "message",
	description: "Post chat from the game.",
	wire: playerWire,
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
} as const satisfies InstanceEvent<typeof playerWire>;
