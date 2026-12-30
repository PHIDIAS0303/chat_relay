import {rocketLine} from "../outbound.js";
import {example, notice, original, type BuiltinData} from "./builtin.js";
import type {EventSpec} from "./registry.js";

export const rocket = {
	id: "ROCKET", label: "Rocket launched", group: "Game events", icon: "rocket",
	description: "Announce each milestone once per force at 1, 2, 5, 10, 20, 50, 100, 200, " +
		"500, 1,000, 2,000, 5,000 launches and so on. The 1, 2, 5 pattern repeats at each power of ten. " +
		"Requires save patching.",
	binding: notice("rocket_launched"),
	variables: {
		count: {
			kind: "number", grouping: true, description: "Rockets launched", missing: "original",
			read: ({data}) => data.count,
		},
		rocket_noun: {
			kind: "text", description: "Rocket or rockets", missing: "original",
			read: ({data}) => {
				if (data.count === undefined) { return undefined; }
				return data.count === 1 ? "rocket" : "rockets";
			},
		},
	},
	template: "{count} {rocket_noun} launched",
	requirement: {rule: "content-or-event-field"},
	example: example("Nauvis Hub", rocketLine(100)),
	original,
	capabilities: {test: "send", help: "description"},
} as const satisfies EventSpec<BuiltinData>;
