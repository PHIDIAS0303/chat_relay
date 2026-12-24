import {isBaseVariable} from "./baseVariables.js";
import {escapeMarkup} from "./markup.js";
import {MAX_TEMPLATE_LENGTH} from "./notices.js";
import {MAX_PLUGIN_NOTICES, validName} from "./pluginSettings.js";
import {decodeOverride, encodeOverride} from "./templateMode.js";

export const PLUGIN_TEMPLATES = "chat_relay.plugin_templates";
export type PluginTemplates = Record<string, {schema: string, override: string}>;
type Fields = Record<string, string | number>;

/** Keep example data out of the saved configuration. Only changes in field names or types break compatibility. */
export function pluginSchema(fields: Fields) {
	return Object.keys(fields).sort().map(name => `${name}:${typeof fields[name]}`).join(",");
}

function schemaFields(schema: string) {
	const entries = schema ? schema.split(",") : [];
	if (entries.length > 8) { throw new Error("Too many plugin template fields"); }
	const result: Fields = {};
	for (const field of entries) {
		const [name, type] = field.split(":");
		if (!validName(name)) { throw new Error("Invalid plugin field name"); }
		result[name] = type === "number" ? 0 : "";
	}
	if (schema !== pluginSchema(result)) { throw new Error("Invalid plugin template schema"); }
	return result;
}

function isEventKey(key: string) {
	const parts = key.split(".");
	return parts.length === 2 && parts.every(validName);
}

export const pluginText = (value: string) => escapeMarkup(value).replaceAll("@", "@\u200b");

/** The label as the provider sent it. The renderer escapes it. Only the relay may add verified emoji markup. */
export interface PluginValue {
	readonly label: string;
	readonly icon?: string;
}

export function pluginValues(fields: Fields): Record<string, PluginValue> {
	return Object.fromEntries(Object.entries(fields).map(([key, value]) => [`plugin.${key}`, {label: String(value)}]));
}

const PREFIX = "plugin.";
/** An event's own variable is `{name}`. One named like a base variable needs `{plugin.name}`. */
export const variableName = (name: string) => (isBaseVariable(name) ? PREFIX + name : name);
/** The renderer's name for a variable of this event, written with or without the prefix. */
export function fieldKey(name: string, values: Readonly<Record<string, unknown>>) {
	const key = PREFIX + name;
	return !isBaseVariable(name) && Object.hasOwn(values, key) ? key : name;
}

export function ownVariables(text: string, values: Readonly<Record<string, unknown>>) {
	return text.replace(/\{([a-z][a-z0-9_]*)\}/g, (_, name: string) => `{${fieldKey(name, values)}}`);
}

export function validatePluginTemplate(text: string, fields: Fields): string | undefined {
	if (!text) { return; }
	if (text.length > MAX_TEMPLATE_LENGTH) { return `Templates are limited to ${MAX_TEMPLATE_LENGTH} characters.`; }
	if (!text.trim()) { return "Enter a message or clear the field to restore the default."; }
	const names = Object.keys(fields);
	const own = ownVariables(text, pluginValues(fields));
	if (names.length && !own.includes("{content}") && !names.some(name => own.includes(`{plugin.${name}}`))) {
		return "Include {content} or a variable from this plugin event.";
	}
}

/**
 * Whether saved wording still fits the event. A plugin that moves to `chatRelay` can add or drop variables,
 * and its numbers become text. The wording stays while every variable in it still exists.
 */
export function fitsEvent({schema, override}: PluginTemplates[string], current: string) {
	if (schema === current) { return true; }
	if (current.includes(":number")) { return false; }
	const {text} = decodeOverride(override);
	const before = pluginValues(schemaFields(schema));
	const now = pluginValues(schemaFields(current));
	const used = ownVariables(text, before);
	return !Object.keys(before).some(key => used.includes(`{${key}}`) && !Object.hasOwn(now, key))
		&& !validatePluginTemplate(text, schemaFields(current));
}

function parseRow(key: string, row: unknown, draft: boolean) {
	if (!isEventKey(key) || !row || typeof row !== "object"
		|| Object.keys(row).length !== 2 || !("schema" in row) || typeof row.schema !== "string"
		|| !("override" in row) || typeof row.override !== "string") {
		throw new Error("Expected plugin.event with schema and override");
	}
	const {text, wrapped} = decodeOverride(row.override);
	const fields = schemaFields(row.schema);
	if (!draft) {
		const problem = validatePluginTemplate(text, fields);
		if (!text || problem) { throw new Error(problem ?? "Remove the entry to restore the default"); }
	}
	return {schema: row.schema, override: encodeOverride(text, wrapped)};
}

function readRows(raw: unknown): Record<string, unknown> {
	if (raw === null || raw === undefined || raw === "") { return {}; }
	if (typeof raw === "string") {
		try { raw = JSON.parse(raw); } catch { throw new Error("Invalid plugin template JSON"); }
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) { throw new Error("Expected plugin templates"); }
	return raw as Record<string, unknown>;
}

/** Retain overrides for absent providers. Validate writes without needing a running provider. */
export function pluginTemplates(raw: unknown, draft = false): PluginTemplates {
	const rows = readRows(raw);
	const keys = Object.keys(rows).sort();
	// A draft can exceed the limit if it retains an absent plugin's template. Keep the rows editable.
	if (!draft && keys.length > MAX_PLUGIN_NOTICES) {
		throw new Error(`Expected up to ${MAX_PLUGIN_NOTICES} plugin templates`);
	}
	const result: PluginTemplates = {};
	for (const key of keys) {
		result[key] = parseRow(key, rows[key], draft);
	}
	return result;
}

/**
 * Clusterio can load a JSON file without invoking the write validator. Keep each valid row and say why the others
 * were dropped, without their wording. Past the limit, the first valid rows by name stay, whatever the file's order.
 */
export function recoverTemplates(raw: unknown, draft = false) {
	const kept: PluginTemplates = {};
	const problems: string[] = [];
	const reason = (error: unknown) => (error instanceof Error ? error.message : "Invalid plugin template");
	let rows: Record<string, unknown>;
	try { rows = readRows(raw); } catch (error) {
		return {kept, problems: [`Dropped all saved plugin templates: ${reason(error)}`]};
	}
	const keys = Object.keys(rows).sort();
	const named = keys.filter(isEventKey);
	let places = draft ? Infinity : MAX_PLUGIN_NOTICES;
	for (const key of named) {
		try {
			const row = parseRow(key, rows[key], draft);
			if (!places) { throw new Error(`Expected up to ${MAX_PLUGIN_NOTICES} plugin templates`); }
			kept[key] = row;
			places -= 1;
		} catch (error) {
			problems.push(`Dropped the saved plugin template ${key}: ${reason(error)}`);
		}
	}
	// Any text can be a key, so count the ones that are not an event.
	const unnamed = keys.length - named.length;
	if (unnamed) { problems.push(`Dropped saved plugin templates without a valid plugin.event name: ${unnamed}`); }
	return {kept, problems};
}

export const storedTemplates = (raw: unknown, draft = false) => recoverTemplates(raw, draft).kept;
