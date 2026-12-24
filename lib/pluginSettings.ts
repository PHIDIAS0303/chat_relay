import {Type, type Static} from "@sinclair/typebox";
import {Check as matches} from "@sinclair/typebox/value";

export const PLUGIN_NOTIFICATIONS = "chat_relay.plugin_notifications";
export const MAX_PLUGIN_NOTICES = 256;
const reserved = new Set(["core", "chat_relay", "constructor", "prototype"]);
/** Logged by the relay and reported by the contract kit. */
export const INVALID_PLUGIN_NAME = "the plugin's name is reserved or not lower_snake_case";

export function validName(name: string) {
	return /^[a-z][a-z0-9_]{0,63}$/.test(name) && !reserved.has(name);
}

export const Choice = Type.Object({
	enabled: Type.Boolean(), maintenance: Type.Boolean(), both: Type.Optional(Type.Boolean()),
}, {additionalProperties: false});
export type Choices = Record<string, Static<typeof Choice>>;
export const disabled = {enabled: false, maintenance: false};

/** An event that is off with no saved route needs no place. */
export const usedPlaces = (entries: Choices) => (
	Object.values(entries).filter(({enabled, maintenance}) => enabled || maintenance).length
);

// Clusterio stores an object. Dashboard drafts and config writes use canonical JSON text.
function readObject(raw: unknown): Record<string, unknown> {
	if (raw === undefined || raw === null) { return {}; }
	if (typeof raw === "string") {
		try { raw = JSON.parse(raw); } catch { throw new Error("Invalid plugin notification JSON"); }
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new Error("Expected an object of plugin notifications");
	}
	return raw as Record<string, unknown>;
}

const isEventKey = (key: string) => {
	const parts = key.split(".");
	return parts.length === 2 && parts.every(validName);
};

export function choices(raw: unknown): Choices {
	const entries: Choices = {};
	const stored = readObject(raw);
	for (const key of Object.keys(stored).sort()) {
		const value = stored[key];
		if (!isEventKey(key) || !matches(Choice, value)) {
			throw new Error("Expected plugin.event with enabled and maintenance switches");
		}
		// Keep an explicit Off, so that a plugin's default cannot turn the event on again.
		entries[key] = {enabled: value.enabled, maintenance: value.maintenance,
			...value.maintenance && value.both ? {both: true} : {}};
	}
	if (usedPlaces(entries) > MAX_PLUGIN_NOTICES) {
		throw new Error(`Expected up to ${MAX_PLUGIN_NOTICES} plugin notifications`);
	}
	return entries;
}

/**
 * Clusterio can restore a JSON file without invoking the write validator. An entry that cannot be used becomes Off.
 * Leaving it out would let the plugin's default turn on an event that an admin may have turned off.
 */
export function recoverChoices(raw: unknown) {
	const kept: Choices = {};
	const problems: string[] = [];
	if (raw === null || raw === undefined || raw === "") { return {kept, problems}; }
	let stored: Record<string, unknown>;
	try { stored = readObject(raw); } catch {
		return {kept, problems: ["Dropped all saved choices for plugin events, because they could not be read"]};
	}
	const keys = Object.keys(stored);
	const named = keys.filter(isEventKey).sort();
	let places = 0;
	for (const key of named) {
		let entry: Choices = {[key]: disabled};
		try { entry = choices({[key]: stored[key]}); } catch {
			problems.push(`Turned off the plugin event ${key}, because its saved choice is invalid`);
		}
		places += usedPlaces(entry);
		const fits = places <= MAX_PLUGIN_NOTICES;
		if (!fits && usedPlaces(entry)) {
			problems.push(`Turned off the plugin event ${key}, because only ${MAX_PLUGIN_NOTICES} can be on`);
		}
		kept[key] = fits ? entry[key] : disabled;
	}
	// Any text can be a key, so count the ones that are not an event.
	const unnamed = keys.length - named.length;
	if (unnamed) { problems.push(`Dropped saved choices without a valid plugin.event name: ${unnamed}`); }
	return {kept, problems};
}

export const storedChoices = (raw: unknown) => recoverChoices(raw).kept;

export function sameChoice(a: Choices[string], b: Choices[string]) {
	return a.enabled === b.enabled && a.maintenance === b.maintenance && Boolean(a.both) === Boolean(b.both);
}

/** The choices that the authors of these events made. */
export const initialChoices = (events: readonly {key: string, initial?: Choices[string]}[]): Choices => (
	Object.fromEntries(events.flatMap(({key, initial}) => (initial ? [[key, initial]] : [])))
);

/** Whether a default for moderators alone still has no channel of its own. */
const waits = (choice: Choices[string], separate: boolean) => (
	choice.enabled && choice.maintenance && !choice.both && !separate
);

/**
 * What applies: the admin's saved choice, or else the default of the event's author. A default for moderators alone
 * waits for a separate maintenance channel. Without one, it would go to regular chat although nobody chose that.
 */
export function withDefaults(saved: Choices, defaults: Choices, separate: boolean): Choices {
	const initial = Object.entries(defaults).map(([key, choice]) => (
		[key, waits(choice, separate) ? {...choice, enabled: false} : choice]
	));
	return {...Object.fromEntries(initial), ...saved};
}

/** Where an event goes now, saved or by default. */
export function describeDelivery(key: string, saved: Choices, defaults: Choices, separate: boolean) {
	if (!saved[key] && defaults[key] && waits(defaults[key], separate)) { return "Waits for a maintenance channel"; }
	const {enabled, maintenance, both} = withDefaults(saved, defaults, separate)[key] ?? disabled;
	if (!enabled) { return "Off"; }
	if (!separate || !maintenance) { return "Chat"; }
	return both ? "Both" : "Maintenance";
}

/** Share the exact changed keys between the review and Clusterio's per-property staged write. */
export function changedChoices(previous: unknown, next: unknown) {
	const before = choices(previous);
	const after = choices(next);
	const patch: Choices = {};
	for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
		if (before[key] && after[key] && sameChoice(before[key], after[key])) { continue; }
		patch[key] = after[key] ?? disabled;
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
		.join(", ") || "No saved choices";
}
