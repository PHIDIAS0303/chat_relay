import type {Static, TObject, TProperties} from "@sinclair/typebox";
import type {EventValues} from "../chatMessages.js";
import type {Target} from "../sides.js";
import {actionLine} from "../outbound.js";
import {sentence} from "../variables/format.js";
import type {TemplateVariable} from "../variables/types.js";
import type {EventSpec, SourceNaming} from "./registry.js";

export interface RenderedLine {
	sentence?: string;
	/** Already processed for Discord, without the trusted sender prefix. */
	chatText?: string;
}
export type BuiltinData = EventValues & RenderedLine;
export type InstanceEvent<P extends TProperties> = EventSpec<Partial<Static<TObject<P>>> & RenderedLine>
	& {readonly wire: P};
export interface ControllerValues {
	status?: string;
	fromInstance?: string;
	toInstance?: string;
}
export type ControllerData = ControllerValues & {sentence?: string, player?: string, online?: number};
type Example = EventSpec<ControllerData>["example"];
export type PairedSpec = EventSpec<ControllerData> & {exampleAt: (name: string) => Example};

export const original = ({data}: {data: {sentence?: string}}) => sentence(data.sentence ?? "");
export function notice<S extends string>(suffix: S, target: Target = "chat", enabled = true) {
	return {type: "notice", suffix, target, enabled} as const;
}

export function example<D extends object>(instanceName: string, line: {message: string, values?: D}) {
	return {
		source: {kind: "instance" as const, id: 0, instanceName},
		data: {...line.values, sentence: line.message},
	};
}

export function playerExample(name: string, kind: string, message: string): Example {
	return example(name, actionLine(kind, message, new Set(["Ada", "Bob", "Charlie"]))!);
}

export const status: TemplateVariable<ControllerValues, "text"> = {
	kind: "text", description: "Status", missing: "original", read: ({data}) => data.status,
};

export const destination: TemplateVariable<ControllerValues, "serverName"> = {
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
