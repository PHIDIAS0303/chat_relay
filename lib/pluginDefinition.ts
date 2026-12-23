import type {InstanceRecord} from "@clusterio/controller";
import {BASE_VARIABLES, isBaseVariable} from "./baseVariables.js";
import {MessageTemplate, WHOLE_PLACEHOLDER, type EventMessage} from "./messages.js";
import {MAX_TEMPLATE_LENGTH} from "./notices.js";
import {formatCount} from "./outbound.js";
import {pluginValues} from "./pluginTemplates.js";
import {validName} from "./pluginSettings.js";

/* What another plugin offers as `chatRelay`. See docs/plugin-notifications.md. */

const MAX_EVENTS = 32;
const MAX_VARIABLES = 8;
const MAX_VALUE = 100;

/** A plugin calls this when its event happens. It never throws, and does nothing when Chat Relay is not listening. */
export type Send = (instance: Readonly<InstanceRecord>, data?: unknown) => void;

export interface PluginEvent {
	trigger: (send: Send) => unknown;
	template: string;
	variables: Readonly<Record<string, (data: unknown) => unknown>>;
	label: string;
	description: string;
	/** Shown in the dashboard. */
	examples: Readonly<Record<string, string>>;
}

/** The message is ours, so it is safe to log. What the other plugin throws is not. */
export class DefinitionError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Short display text without links, file paths or control characters. */
export function plain(value: string) {
	return value.length <= 200 && value.trim().length > 0
		&& !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\/]|\w+:\/|www\.|discord\.gg/iu.test(value);
}

/** A value as people read it. Null when it cannot be shown. */
function display(value: unknown): string | null {
	if (value === undefined || value === null || value === "") { return ""; }
	if (typeof value === "number") { return Number.isFinite(value) ? formatCount.format(value) : null; }
	if (typeof value !== "string") { return null; }
	const text = value.replace(/\s+/g, " ").trim();
	const short = text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE - 1)}…` : text;
	return !short || plain(short) ? short : null;
}

/** Every variable of an event. A function that fails leaves a blank, and the message is still sent. */
export function readVariables(
	{variables}: Pick<PluginEvent, "variables">, data: unknown, failed: (name: string) => void,
) {
	return Object.fromEntries(Object.entries(variables).map(([name, read]) => {
		let text: string | null = null;
		try { text = display(read(data)); } catch { /* Reported below, without the other plugin's text. */ }
		if (text === null) { failed(name); }
		return [name, text ?? ""];
	}));
}

function checkTemplate(template: unknown, variables: PluginEvent["variables"]): string {
	if (typeof template !== "string" || !template.trim()) { throw new DefinitionError("needs a template"); }
	if (template.length > MAX_TEMPLATE_LENGTH) {
		throw new DefinitionError(`has a template over ${MAX_TEMPLATE_LENGTH} characters`);
	}
	for (const [word, name] of template.matchAll(/\{([^{}]*)\}/g)) {
		const match = WHOLE_PLACEHOLDER.exec(word);
		const base = Boolean(match?.[2]) || (name !== "content" && BASE_VARIABLES.has(name));
		if (!base && !Object.hasOwn(variables, name)) {
			throw new DefinitionError(`uses ${word} in its template, which is not one of its variables`);
		}
	}
	return template;
}

function checkVariables(raw: unknown = {}): PluginEvent["variables"] {
	if (!isRecord(raw)) { throw new DefinitionError("needs an object of variables"); }
	const names = Object.keys(raw);
	if (names.length > MAX_VARIABLES) { throw new DefinitionError(`has more than ${MAX_VARIABLES} variables`); }
	for (const name of names) {
		if (!validName(name)) { throw new DefinitionError("has a variable name that is not lower_snake_case"); }
		if (isBaseVariable(name)) {
			throw new DefinitionError(`cannot reuse {${name}}, which every template already has`);
		}
		if (typeof raw[name] !== "function") { throw new DefinitionError(`needs a function for {${name}}`); }
	}
	return {...raw} as PluginEvent["variables"];
}

function wording(raw: unknown, fallback: string, option: string, limit: number) {
	if (raw === undefined) { return fallback; }
	if (typeof raw !== "string" || raw.length > limit || !plain(raw)) {
		throw new DefinitionError(`needs a ${option} of plain text, up to ${limit} characters`);
	}
	return raw;
}

function define(name: string, raw: unknown): PluginEvent {
	if (!isRecord(raw)) { throw new DefinitionError("must be an object"); }
	if (typeof raw.trigger !== "function") { throw new DefinitionError("needs a trigger function"); }
	const variables = checkVariables(raw.variables);
	const words = name.replaceAll("_", " ");
	const event = {
		// Keep `this` for a definition that is an object with methods.
		trigger: (send: Send) => (raw as {trigger: PluginEvent["trigger"]}).trigger(send),
		template: checkTemplate(raw.template, variables), variables,
		label: wording(raw.label, words[0].toUpperCase() + words.slice(1), "label", 64),
		description: wording(raw.description, "", "description", 200),
	};
	if (raw.example === undefined) {
		return {...event, examples: Object.fromEntries(Object.keys(variables).map(key => (
			[key, key.replaceAll("_", " ")]
		)))};
	}
	const examples = readVariables(event, raw.example, key => {
		throw new DefinitionError(`cannot work out {${key}} from its example`);
	});
	return {...event, examples};
}

/** Check one plugin's definition. A mistake in one event leaves its other events working. */
export function pluginEvents(raw: unknown, invalid: (problem: string) => void): Map<string, PluginEvent> {
	const events = new Map<string, PluginEvent>();
	if (!isRecord(raw) || (raw.events !== undefined && !isRecord(raw.events))) {
		invalid("chatRelay must be an object with events");
		return events;
	}
	const entries = Object.entries(raw.events ?? {});
	if (entries.length > MAX_EVENTS) {
		invalid(`chatRelay has more than ${MAX_EVENTS} events`);
		return events;
	}
	for (const [name, event] of entries) {
		if (!validName(name)) {
			invalid("an event name is not lower_snake_case");
			continue;
		}
		try { events.set(name, define(name, event)); } catch (err) {
			invalid(`${name} ${err instanceof DefinitionError ? err.message : "could not be read"}`);
		}
	}
	return events;
}

export function eventMessage(event: PluginEvent, values: Record<string, string>, override?: string): EventMessage {
	return {template: event.template, override, values: pluginValues(values)};
}

/** The default sentence with the examples, for the dashboard. */
export function exampleText(event: PluginEvent) {
	return MessageTemplate.renderEvent("{content}", eventMessage(event, event.examples), {
		instanceName: BASE_VARIABLES.get("instance_name")!.example, hostName: BASE_VARIABLES.get("host_name")!.example,
		instance: {version: "2.0.77", port: 34200, whitelist: true, modPack: "Vanilla Plus"},
		seconds: Math.floor(Date.now() / 1000),
	});
}
