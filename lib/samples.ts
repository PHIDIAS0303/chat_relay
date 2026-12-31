import {NOTICE_KINDS, NOTICES, type TestKind} from "../index.js";
import {TEMPLATES, TEMPLATE_KINDS, type TemplateKind} from "./templates.js";
import {catalog, descriptor, exampleFor} from "./events/catalog.js";
import {decodeOverride} from "./templateMode.js";
import {ChannelDirectory, type InstanceView} from "./channels.js";
import {DEFAULT_PING_MODE, discordContent, type PingMode} from "./pings.js";
import type {MessageTemplate} from "./messages.js";
import {DEFAULT_SERVER, DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, SEPARATE_MAINTENANCE} from "./settings.js";
export {sampleAchievement} from "./events/achievement.js";

export const sampleInstance = {version: "2.0.77", port: 34200, whitelist: true, modPack: "Vanilla Plus"};

export const testEvents = NOTICE_KINDS.filter(kind => descriptor(kind).capabilities.test === "send")
	.map(value => ({value, label: TEMPLATES[value].label}));
export const previewEvents = TEMPLATE_KINDS.map(value => ({
	value, label: descriptor(value).binding.type === "chat" ? "Chat" : TEMPLATES[value].label,
}));

export function exampleMessage(
	kind: TemplateKind, instance: string | undefined, format: MessageTemplate, seconds: number,
	pingMode: PingMode = DEFAULT_PING_MODE, example = exampleFor(kind, instance),
): string {
	const {source, data} = example;
	const name = source.kind === "host" ? source.hostName : instance ?? source.instanceName;
	const spec = descriptor(kind);
	const content = data.sentence ?? spec.sample;
	let result: string | null;
	if (spec.sourceNaming) {
		result = format.statusNotice(kind, name, data.status!, seconds);
	} else if (spec.binding.type === "chat") {
		const line = discordContent({kind: "CHAT", message: content}, pingMode);
		result = line && format.renderChat(name, line, seconds);
	} else {
		result = format.render(name, content, seconds);
	}
	if (result === null) { throw new Error(`Missing sample for ${kind}`); }
	return result.trim();
}

export function sampleValues(kind: TemplateKind, instance?: string, example = exampleFor(kind, instance)) {
	const {sentence: _sentence, ...values} = example.data;
	return Object.keys(values).length ? values : undefined;
}

export function previewCases(kind: TemplateKind, override?: string | null) {
	const {text} = decodeOverride(override ?? null);
	return catalog.events[kind].spec.previews?.filter(({field}) => text.includes(`{${field}}`)) ?? [];
}

type RouteReader = (field: typeof DEFAULT_SERVER | typeof DEFAULT_CHANNEL | typeof DEFAULT_MAINTENANCE
	| typeof SEPARATE_MAINTENANCE | typeof NOTICES[TestKind]["maintenanceField" | "bothField"]) => unknown;

export function usesMaintenance(kind: TestKind, get: RouteReader) {
	return Boolean(get(SEPARATE_MAINTENANCE) && get(NOTICES[kind].maintenanceField));
}

/** Use the live relay's inheritance and opt-out rules for both preview and delivery. */
export function sampleRoute(
	kind: TestKind,
	get: RouteReader,
	instance?: InstanceView,
) {
	const server = get(DEFAULT_SERVER);
	const directory = new ChannelDirectory(
		get(DEFAULT_CHANNEL), [], get(DEFAULT_MAINTENANCE), typeof server === "string" ? server : null,
	);
	const separate = usesMaintenance(kind, get);
	const route = directory.destination(instance, separate);
	if (!route) { return null; }
	const both = separate && get(NOTICES[kind].bothField) === true;
	return {...route, ...both && {both}, ...!route.chat && {server}};
}
