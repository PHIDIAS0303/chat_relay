import {Type} from "@sinclair/typebox";
import {SAMPLE_TECHNOLOGY_ID} from "../iconPack.js";
import {researchLine} from "../outbound.js";
import {example, notice, original, type InstanceEvent} from "./builtin.js";

const wire = {technology: Type.String(), research: Type.String()};

export const research = {
	id: "RESEARCH", label: "Research Complete", group: "Game events", icon: "experiment",
	description: "Announce completed research with its technology icon when available. Requires save patching.",
	wire,
	binding: notice("research_finished"),
	variables: {
		technology: {
			kind: "text", description: "Technology", missing: "original",
			read: ({data}) => data.technology || undefined,
		},
		research: {
			kind: "text", description: "Research", missing: "original", read: ({data}) => data.research || undefined,
		},
	},
	template: "{research} has been researched",
	requirement: {rule: "content-or-event-field"},
	example: example("Nauvis Hub", researchLine(SAMPLE_TECHNOLOGY_ID, 6)),
	original,
	capabilities: {test: "send", presentation: {media: "research"}},
} as const satisfies InstanceEvent<typeof wire>;
