import {transferLine} from "../outbound.js";
import {online, user} from "../variables/player.js";
import {destination, example, original, type PairedSpec} from "./builtin.js";

export const transferExample = (name: string) => example(name, transferLine("Ada", 3, name, "Nauvis Hub"));

export const transfer = {
	id: "TRANSFER", label: "Player transfer", group: "Players", icon: "swap",
	description: "Describe a player transfer.",
	binding: {type: "paired", field: "chat_relay.template_player_transfers", instances: "different"},
	variables: {
		user,
		from_instance: {
			kind: "serverName", description: "Origin", missing: "original", read: ({data}) => data.fromInstance,
		},
		to_instance: destination, online,
	},
	template: "**`{user}`** moved from {from_instance} to {to_instance} · {online} online",
	requirement: {rule: "content-or-event-field"},
	example: transferExample("Fulgora"),
	exampleAt: transferExample,
	original,
	capabilities: {test: "preview"},
} as const satisfies PairedSpec;
