import {Type, type Static} from "@sinclair/typebox";
import {Check as matches} from "@sinclair/typebox/value";

export const PLUGIN_NOTIFICATIONS = "chat_relay.plugin_notifications";
export const MAX_PLUGIN_NOTICES = 256;
const reserved = new Set(["core", "chat_relay", "constructor", "prototype"]);
export function validName(name: string) {
	return /^[a-z][a-z0-9_]{0,63}$/.test(name) && !reserved.has(name);
}

const Choice = Type.Object({
	enabled: Type.Boolean(), maintenance: Type.Boolean(), both: Type.Optional(Type.Boolean()),
}, {additionalProperties: false});
export type Choices = Record<string, Static<typeof Choice>>;
export const disabled = {enabled: false, maintenance: false};

// Clusterio stores an object. Dashboard drafts and config writes use canonical JSON text.
export function choices(raw: unknown): Choices {
	if (raw === undefined || raw === null) { return {}; }
	if (typeof raw === "string") {
		try { raw = JSON.parse(raw); } catch { throw new Error("Invalid plugin notification JSON"); }
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new Error("Expected an object of plugin notifications");
	}
	const entries: Choices = {};
	for (const key of Object.keys(raw).sort()) {
		const parts = key.split(".");
		const value: unknown = (raw as Record<string, unknown>)[key];
		if (parts.length !== 2 || !parts.every(validName) || !matches(Choice, value)) {
			throw new Error("Expected plugin.event with enabled and maintenance switches");
		}
		if (value.enabled || value.maintenance) {
			entries[key] = {enabled: value.enabled, maintenance: value.maintenance,
				...value.maintenance && value.both ? {both: true} : {}};
		}
	}
	// stageProp stores an explicit Off value when a dashboard choice is cleared.
	if (Object.keys(entries).length > MAX_PLUGIN_NOTICES) {
		throw new Error(`Expected up to ${MAX_PLUGIN_NOTICES} plugin notifications`);
	}
	return entries;
}

// Clusterio can restore an old JSON file without invoking the write validator.
export function storedChoices(raw: unknown): Choices {
	try { return choices(raw); } catch { return {}; }
}

/** Share the exact changed keys between the review and Clusterio's per-property staged write. */
export function changedChoices(previous: unknown, next: unknown) {
	const before = choices(previous);
	const after = choices(next);
	const patch: Choices = {};
	for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
		const old = before[key] ?? disabled;
		const value = after[key] ?? disabled;
		if (old.enabled !== value.enabled || old.maintenance !== value.maintenance || old.both !== value.both) {
			patch[key] = value;
		}
	}
	return patch;
}

export function describeChoice(value: Choices[string] = disabled, separate?: boolean) {
	if (value.both && value.maintenance && value.enabled && separate) { return "Both"; }
	if (separate && value.enabled && value.maintenance) { return "Maintenance"; }
	const on = separate === undefined ? "On" : "Chat";
	const state = value.enabled ? on : "Off";
	if (value.both) { return `${state} (Both saved)`; }
	return value.maintenance ? `${state} (Maintenance Only saved)` : state;
}

export function describeChoices(raw: unknown) {
	return Object.entries(storedChoices(raw)).map(([key, value]) => `${key} · ${describeChoice(value)}`)
		.join(", ") || "All off";
}
