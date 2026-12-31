import {escapeLineStart} from "../markup.js";
import {CHAT_PREFIX} from "../outbound.js";
import {DEFAULT_PING_MODE, discordContent} from "../pings.js";
import {processedChat} from "../variables/format.js";
import {playerWire, user} from "../variables/player.js";
import {playerExample, original, type InstanceEvent} from "./builtin.js";

/** Split after item and GPS processing. Only the legacy content slot depends on the chosen wording. */
export function chatParts(line: string, body?: string) {
	const sender = body && CHAT_PREFIX.exec(line);
	if (!sender) { return; }
	const chatText = escapeLineStart(line.slice(sender[0].length));
	return {content: body.includes("{user}") ? chatText : line, values: {player: sender[1], chatText}};
}

const sample = playerExample("Nauvis Hub", "CHAT", "Ada: Copper is running low [gps=-23.5,18,nauvis]");
const line: string = discordContent({kind: "CHAT", message: sample.data.sentence!}, DEFAULT_PING_MODE)!;

export const chat = {
	id: "CHAT", label: "Player chat", group: "Players", icon: "message",
	description: "Post chat from the game.",
	wire: playerWire,
	binding: {
		type: "chat", field: "chat_relay.player_chat_template",
		direction: "chat_relay.factorio_to_discord",
	},
	variables: {
		user: {...user, example: "Ada"},
		message: {
			kind: "fragment", description: "Message without the sender", missing: "original",
			example: chatParts(line, "{message}")!.values.chatText,
			read: ({data}) => (data.chatText === undefined ? undefined : processedChat(data.chatText)),
		},
	},
	template: "**`{user}`**: {content}",
	requirement: {rule: "one-of", names: ["content", "message"]},
	example: sample,
	original,
	capabilities: {
		test: "preview", presentation: {media: "map"},
		help: "For chat and /shout, {message} is the text alone. {content} includes the sender unless you use {user}.",
	},
} as const satisfies InstanceEvent<typeof playerWire>;
