import {NOTICE_KINDS, NOTICES, type TestKind} from "../index.js";
import {TEMPLATES, TEMPLATE_KINDS, type TemplateKind} from "./templates.js";
import {SAMPLE_TECHNOLOGY_ID} from "./iconPack.js";
import {ChannelDirectory, type InstanceView} from "./channels.js";
import {DEFAULT_PING_MODE, discordContent, type PingMode} from "./pings.js";
import type {MessageTemplate} from "./messages.js";
import {DEFAULT_SERVER, DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, SEPARATE_MAINTENANCE} from "./settings.js";
import {
	achievementLine, actionLine, autosaveFilename, autosaveLine, deathLine, researchLine, rocketLine, transferLine,
	type OutboundLine,
} from "./outbound.js";

type Example = {name: string} & (
	| {message: string}
	| {line: (name: string) => Pick<OutboundLine, "message" | "values">}
	| {render: (format: MessageTemplate, name: string, seconds: number) => string | null}
);

export const sampleInstance = {version: "2.0.77", port: 34200, whitelist: true, modPack: "Vanilla Plus"};

// Mock names are for the preview only. A test uses its selected instance and saved route.
const samplePlayers = new Set(["Ada", "Bob", "Charlie"]);
export const sampleAchievement = {title: "Getting on track", description: "Build a locomotive."};
const examples: Record<TemplateKind, Example> = {
	TRANSFER: {name: "Fulgora", line: name => transferLine("Ada", 3, name, "Nauvis Hub")},
	RECONNECT: {name: "Fulgora", line: name => transferLine("Ada", 3, name)},
	CHAT: {name: "Nauvis Hub", message: "Ada: Copper is running low [gps=-23.5,18,nauvis]"},
	JOIN: {name: "Nauvis Hub", message: "Ada joined the game"},
	LEAVE: {name: "Fulgora", message: "Ada left the game"},
	KICK: {name: "Gleba", message: "Ada was kicked. Reason: Spamming"},
	ROCKET: {name: "Nauvis Hub", line: () => rocketLine(100)},
	RESEARCH: {name: "Nauvis Hub", line: () => researchLine(SAMPLE_TECHNOLOGY_ID, 6)},
	DEATH: {name: "Nauvis Hub", line: () => deathLine("Ada", "big-biter")},
	ACHIEVEMENT: {name: "Nauvis Hub", line: () => achievementLine("Ada", sampleAchievement)},
	INSTANCE: {
		name: "Vulcanus",
		render: (format, name, seconds) => format.instanceNotice(name, "starting", "running", seconds),
	},
	HOST: {
		name: "Example host",
		render: (format, name, seconds) => format.hostNotice(name, "connect", seconds),
	},
	AUTOSAVE: {
		name: "Gleba",
		render: (format, name, seconds) => format.render(name, autosaveLine("_autosave2.zip"), seconds),
	},
};

export const testEvents = NOTICE_KINDS.map(value => ({value, label: TEMPLATES[value].label}));
export const previewEvents = TEMPLATE_KINDS.map(value => ({
	value, label: value === "CHAT" ? "Chat" : TEMPLATES[value].label,
}));

export function exampleMessage(
	kind: TemplateKind, instance: string | undefined, format: MessageTemplate, seconds: number,
	pingMode: PingMode = DEFAULT_PING_MODE,
): string {
	const sample = examples[kind];
	const name = kind === "HOST" ? sample.name : instance ?? sample.name;
	let result: string | null;
	if ("message" in sample) {
		const line = actionLine(kind, sample.message, samplePlayers);
		const content = line && discordContent(line, pingMode);
		result = content && (kind === "CHAT" ? format.renderChat(name, content, seconds)
			: format.render(name, content, seconds));
	} else if ("line" in sample) {
		result = format.render(name, sample.line(name).message, seconds);
	} else {
		result = sample.render(format, name, seconds);
	}
	if (!result) { throw new Error(`Missing sample for ${kind}`); }
	return result.trim();
}

/** What the sample of an event reports beside its sentence. */
export function sampleValues(kind: TemplateKind, instance?: string) {
	const sample = examples[kind];
	if (kind === "HOST" || kind === "INSTANCE") { return {status: kind === "HOST" ? "CONNECTED" : "STARTED"}; }
	if (kind === "AUTOSAVE") { return {filename: autosaveFilename("_autosave2.zip")}; }
	if ("line" in sample) { return sample.line(instance ?? sample.name).values; }
	return "message" in sample ? actionLine(kind, sample.message, samplePlayers)?.values : undefined;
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
