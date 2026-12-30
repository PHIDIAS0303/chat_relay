import {achievementLine} from "../outbound.js";
import {user} from "../variables/player.js";
import {example, notice, original, type BuiltinData} from "./builtin.js";
import type {EventSpec} from "./registry.js";

export const sampleAchievement = {title: "Getting on track", description: "Build a locomotive."};

export const achievement = {
	id: "ACHIEVEMENT", label: "Achievements", group: "Game events", icon: "trophy",
	description: "Show achievement unlocks reported by Factorio. Requires save patching and an eligible save.",
	binding: notice("achievements"),
	variables: {
		user,
		achievement: {
			kind: "text", description: "Achievement", missing: "original",
			read: ({data}) => data.achievement || undefined,
		},
	},
	template: "**`{user}`** unlocked an achievement! 🏆",
	requirement: {rule: "content-or-event-field"},
	example: example("Nauvis Hub", achievementLine("Ada", sampleAchievement)),
	original,
	capabilities: {test: "send", presentation: {media: "achievement", field: "achievement"}},
} as const satisfies EventSpec<BuiltinData>;
