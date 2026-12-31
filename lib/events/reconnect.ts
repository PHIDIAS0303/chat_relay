import {transferLine} from "../outbound.js";
import {online, user} from "../variables/player.js";
import {destination, example, original, type PairedSpec} from "./builtin.js";

export const reconnectExample = (name: string) => example(name, transferLine("Ada", 3, name));

export const reconnect = {
	id: "RECONNECT", label: "Player reconnect", group: "Players", icon: "reload",
	description: "Describe a player reconnect.",
	binding: {type: "paired", field: "chat_relay.template_player_reconnects", instances: "same"},
	variables: {user, online, to_instance: destination},
	template: "**`{user}`** reconnected to {to_instance} · {online} online",
	requirement: {rule: "content-or-event-field"},
	example: reconnectExample("Fulgora"),
	exampleAt: reconnectExample,
	original,
	capabilities: {test: "preview"},
} as const satisfies PairedSpec;
