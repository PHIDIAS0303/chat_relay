import {Type} from "@sinclair/typebox";
import {action, online, presenceWire, user} from "../variables/player.js";
import {notice, playerExample, original, type InstanceEvent} from "./builtin.js";

const wire = {...presenceWire, reason: Type.Union([Type.String(), Type.Null()])};
const sample = playerExample("Gleba", "KICK", "Ada was kicked. Reason: Spamming");

export const kick = {
	id: "KICK", label: "Player kicks", group: "Players", icon: "logout",
	description: "Post who was kicked and the reason given.",
	wire,
	binding: notice("player_kicks"),
	variables: {
		user, online, action,
		reason: {kind: "text", description: "Kick reason", missing: "original", read: ({data}) => data.reason},
	},
	template: "**`{user}`** {action} · {online} online",
	requirement: {rule: "content-or-event-field"},
	example: sample,
	previews: [
		{field: "reason", label: "No reason", example: playerExample("Gleba", "KICK", "Ada was kicked.")},
		{
			field: "reason", label: "Older host",
			example: {source: sample.source, data: {sentence: sample.data.sentence}},
		},
	],
	original,
	capabilities: {test: "send"},
} as const satisfies InstanceEvent<typeof wire>;
