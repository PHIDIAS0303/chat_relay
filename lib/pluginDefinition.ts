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
// More than enough to fill a value after invisible characters are dropped.
const MAX_READ = 1000;
const MAX_EXAMPLE = 512;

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
	/** The default sentence with the examples. */
	sample: string;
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

/** Unlike `plain`, this allows a slash between words or before a number, as in `AC/DC` and `5 /10`. */
const LINK_OR_PATH = /\w:\/|www\.|discord\.gg|discord(?:app)?\.com\/invite|\\|(?:^|[^\p{L}\p{M}\p{N}%+])\/[^\s\d]/iu;

/** Shorten text without leaving half of an emoji. */
const cut = (text: string, length: number) => text.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");

/** A value as people read it. Null when it cannot be shown. */
function display(value: unknown): string | null {
	if (value === undefined || value === null) { return ""; }
	if (typeof value === "number" && !Number.isFinite(value)) { return null; }
	if (typeof value !== "number" && typeof value !== "string") { return null; }
	const raw = typeof value === "number" ? formatCount.format(value) : cut(value, MAX_READ);
	// Drop invisible characters, except the one that joins emojis.
	const text = raw.replace(/\s+/g, " ").replace(/(?!\u200d)[\p{Cc}\p{Cf}]/gu, "").trim();
	if (LINK_OR_PATH.test(text)) { return null; }
	if (text.length <= MAX_VALUE) { return text; }
	return `${cut(text, MAX_VALUE - 1)}…`;
}

/** An async function returns too late to be used. Without this, its failure would stop the controller. */
function settled(value: unknown) {
	if (value && typeof (value as {then?: unknown}).then === "function") { Promise.resolve(value).catch(() => {}); }
	return value;
}

/** Every variable of an event. A function that fails leaves a blank, and the message is still sent. */
export function readVariables(
	{variables}: Pick<PluginEvent, "variables">, data: unknown, failed: (name: string) => void,
) {
	return Object.fromEntries(Object.entries(variables).map(([name, read]) => {
		let text: string | null = null;
		try { text = display(settled(read(data))); } catch { /* Reported below, without the other plugin's text. */ }
		if (text === null) { failed(name); }
		return [name, text ?? ""];
	}));
}

/** The names a template uses beside the base variables. */
function templateNames(template: unknown) {
	if (typeof template !== "string" || !template.trim()) { throw new DefinitionError("needs a template"); }
	if (template.length > MAX_TEMPLATE_LENGTH) {
		throw new DefinitionError(`has a template over ${MAX_TEMPLATE_LENGTH} characters`);
	}
	const words = [...template.matchAll(/\{([^{}]*)\}/g)];
	if (words.length > MAX_VARIABLES) {
		throw new DefinitionError(`uses more than ${MAX_VARIABLES} variables in its template`);
	}
	return words.flatMap(([word, name]) => {
		if (WHOLE_PLACEHOLDER.exec(word)?.[2] || (name !== "content" && BASE_VARIABLES.has(name))) { return []; }
		if (isBaseVariable(name) || !validName(name)) {
			throw new DefinitionError(`uses ${word} in its template, which cannot be a variable`);
		}
		return [name];
	});
}

/** A name that the template uses without a function is a field of the data. */
function field(name: string) {
	return (data: unknown) => {
		if (!isRecord(data) || !(name in data)) { throw new Error("Missing field"); }
		return data[name];
	};
}

function readers(raw: unknown = {}, names: string[]): PluginEvent["variables"] {
	if (!isRecord(raw)) { throw new DefinitionError("needs an object of variables"); }
	const own = Object.keys(raw);
	for (const name of own) {
		if (!validName(name)) {
			throw new DefinitionError("has a variable name that is reserved or not lower_snake_case");
		}
		if (isBaseVariable(name)) {
			throw new DefinitionError(`cannot reuse {${name}}, which every template already has`);
		}
		if (typeof raw[name] !== "function") { throw new DefinitionError(`needs a function for {${name}}`); }
	}
	const variables = {...Object.fromEntries(names.map(name => [name, field(name)])), ...raw};
	if (Object.keys(variables).length > MAX_VARIABLES) {
		throw new DefinitionError(`has more than ${MAX_VARIABLES} variables`);
	}
	return variables as PluginEvent["variables"];
}

function wording(raw: unknown, fallback: string, option: string, limit: number) {
	if (raw === undefined || raw === "") { return fallback; }
	if (typeof raw !== "string" || raw.length > limit || !plain(raw)) {
		throw new DefinitionError(`needs a ${option} of plain text, up to ${limit} characters`);
	}
	return raw;
}

function define(name: string, raw: unknown): PluginEvent {
	if (!isRecord(raw)) { throw new DefinitionError("must be an object"); }
	if (typeof raw.trigger !== "function") { throw new DefinitionError("needs a trigger function"); }
	const variables = readers(raw.variables, templateNames(raw.template));
	const words = name.replaceAll("_", " ");
	const event = {
		// Keep `this` for a definition that is an object with methods.
		trigger: (send: Send) => (raw as {trigger: PluginEvent["trigger"]}).trigger(send),
		template: raw.template as string, variables,
		label: wording(raw.label, words[0].toUpperCase() + words.slice(1), "label", 64),
		description: wording(raw.description, "", "description", 200),
	};
	const examples = raw.example === undefined
		? Object.fromEntries(Object.keys(variables).map(key => [key, key.replaceAll("_", " ")]))
		: readVariables(event, raw.example, key => {
			throw new DefinitionError(`cannot work out {${key}} from its example`);
		});
	const sample = exampleText(event, examples);
	if (sample.length > MAX_EXAMPLE) {
		throw new DefinitionError("has an example that is too long for the dashboard");
	}
	return {...event, examples, sample};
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
			invalid("an event name is reserved or not lower_snake_case");
			continue;
		}
		try { events.set(name, define(name, event)); } catch (err) {
			invalid(`${name} ${err instanceof DefinitionError ? err.message : "could not be read"}`);
		}
	}
	return events;
}

export function eventMessage(
	event: Pick<PluginEvent, "template">, values: Record<string, string>, override?: string,
): EventMessage {
	return {template: event.template, override, values: pluginValues(values)};
}

function exampleText(event: Pick<PluginEvent, "template">, examples: Record<string, string>) {
	return MessageTemplate.renderEvent("{content}", eventMessage(event, examples), {
		instanceName: BASE_VARIABLES.get("instance_name")!.example,
		hostName: BASE_VARIABLES.get("host_name")!.example,
		instance: {version: "2.0.77", port: 34200, whitelist: true, modPack: "Vanilla Plus"},
		seconds: Math.floor(Date.now() / 1000),
	});
}
