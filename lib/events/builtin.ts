import type {EventValues} from "../chatMessages.js";
import {actionLine, type OutboundLine} from "../outbound.js";
import {sentence} from "../variables/format.js";
import type {TemplateVariable} from "../variables/types.js";
import type {EventSpec, SourceNaming} from "./registry.js";

export type BuiltinData = EventValues & {sentence?: string};
type Example = EventSpec<BuiltinData>["example"];
export type PairedSpec = EventSpec<BuiltinData> & {exampleAt: (name: string) => Example};

export const original = ({data}: {data: BuiltinData}) => sentence(data.sentence ?? "");
export function notice<S extends string>(suffix: S, target: "chat" | "maintenance" = "chat", enabled = true) {
	return {type: "notice", suffix, target, enabled} as const;
}

export function example(instanceName: string, line: Pick<OutboundLine, "message" | "values">): Example {
	return {
		source: {kind: "instance", id: 0, instanceName},
		data: {...line.values, sentence: line.message},
	};
}

export function playerExample(name: string, kind: string, message: string) {
	return example(name, actionLine(kind, message, new Set(["Ada", "Bob", "Charlie"]))!);
}

export const status: TemplateVariable<EventValues, "text"> = {
	kind: "text", description: "Status", missing: "original", read: ({data}) => data.status,
};

export const destination: TemplateVariable<EventValues, "serverName"> = {
	kind: "serverName", description: "Destination", missing: "original", read: ({data}) => data.toInstance,
};

export function namesSource(rule: SourceNaming, text?: string | null) {
	return rule.tokens.some(token => text?.includes(token));
}

/** Preserve an edited status label when its layout stops naming the source. */
export function prepareBody(text: string, rule?: SourceNaming, layout?: string | null) {
	if (!rule || namesSource(rule, layout) || namesSource(rule, text) || text.includes("{content}")) { return text; }
	if (!text.includes(rule.label)) { return text; }
	const literal = rule.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return text.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${literal}`, "u"), rule.namedLabel);
}
