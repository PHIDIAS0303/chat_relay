import {Type} from "@sinclair/typebox";
import {playerWire, user} from "../../lib/variables/player.js";
import {notice, type InstanceEvent} from "../../lib/events/builtin.js";

const wire = {...playerWire, degrees: Type.Number()};

export const labReading = {
	id: "LAB_READING", label: "Lab reading", description: "Report a temperature.", group: "Game events",
	wire,
	binding: notice("lab_reading", "maintenance", false),
	variables: {
		user,
		degrees: {
			kind: "number", grouping: false, description: "Temperature", missing: "original",
			read: ({data}) => data.degrees,
		},
	},
	template: "{user} recorded {degrees} °C",
	requirement: {rule: "content-or-event-field"},
	example: {
		source: {kind: "instance", id: 1, instanceName: "Nauvis"},
		data: {player: "Ada", degrees: 0},
	},
	capabilities: {test: "send"},
} as const satisfies InstanceEvent<typeof wire>;
