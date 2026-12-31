import {decodeOverride, encodeOverride} from "./templateMode.js";
import {templateKind} from "./templates.js";
import {descriptor} from "./events/catalog.js";
import {PLUGIN_TEMPLATES} from "./pluginTemplates.js";
import {parsePingMode, PING_MODES} from "./pings.js";
import {CommandError} from "@clusterio/lib";
import {parseChannelSetting} from "./channels.js";
import {parseInviteSetting} from "./invites.js";
import {oneLine} from "./oneLine.js";
import {
	DETECT_TRANSFERS, DEFAULT_SERVER, INSTANCE_CHANNEL, INVITE, PING_COORDINATES, PING_MAPS,
	isChannelField, messageSetting, fieldsOf, keyOf, valuesOf, type Edit, type Owner, type Value,
} from "./settings.js";
import {
	changedChoices, choices, type Choices, MAX_PLUGIN_NOTICES, PLUGIN_NOTIFICATIONS, usedPlaces,
} from "./pluginSettings.js";

type Settings = Record<string, Value | Choices | {body: string}>;
export interface InstanceRef { id: number; name: string }
export interface Seed {
	version: 1 | 2;
	controller: Settings;
	instances: {id: number; name: string; settings: Settings}[];
}

const short = (field: string) => field.replace(/^chat_relay\./, "");

/** Keep older readers usable when the export has no new options. */
export function seedVersion(settings: Settings): 1 | 2 {
	return Object.keys(settings).some(key => newField(`chat_relay.${key}`)
		|| (templateKind(`chat_relay.${key}`) && typeof settings[key] === "object" && settings[key])) ? 2 : 1;
}

function newField(field: string) {
	const kind = templateKind(field);
	return field === PING_MAPS || field === PLUGIN_TEMPLATES || field === DETECT_TRANSFERS
		|| Boolean(kind && descriptor(kind).binding.type === "paired");
}

/** Only plugin settings that are safe to read. The token is write-only. */
export function exportSettings(owner: Owner, config: unknown): Settings {
	const values = new Map(valuesOf(owner, config));
	const settings: Settings = {};
	for (const field of fieldsOf(owner)) {
		const value = values.get(keyOf(owner, field));
		if (value === undefined) { throw new CommandError(`Cannot read ${field}`); }
		// Export what actually runs, even when the raw config contains invalid text.
		const setting = messageSetting(field, value);
		const normal = setting ? setting.effective || null : value;
		if (newField(field) && normal === null) { continue; }
		if ((field === DETECT_TRANSFERS || field === PING_MAPS) && normal === true) { continue; }
		const own = templateKind(field) && typeof normal === "string" ? decodeOverride(normal) : null;
		if (field === PLUGIN_NOTIFICATIONS) { settings[short(field)] = choices(value); } else {
			settings[short(field)] = own?.wrapped ? {body: own.text} : normal;
		}
	}
	return settings;
}

function record(value: unknown, label: string, allowed?: string[]): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new CommandError(`Expected object for ${label}`);
	}
	if (allowed && Object.keys(value).some(k => !allowed.includes(k))) {
		throw new CommandError(`Unexpected key in ${label}`);
	}
	return value as Record<string, unknown>;
}

function pingSetting(raw: unknown, cli: boolean) {
	if (cli && (raw === "true" || raw === "on")) { return "coordinates"; }
	if (cli && raw === "false") { return "as-typed"; }
	const mode = parsePingMode(raw);
	if (!mode) { throw new CommandError(`Expected one of ${PING_MODES.join(", ")} for ${PING_COORDINATES}`); }
	return mode;
}

function overrideValue(raw: unknown, cli: boolean) {
	if (cli && typeof raw === "string" && raw.startsWith("body:")) {
		return encodeOverride(raw.slice(5), true);
	}
	if (raw && typeof raw === "object") {
		const body = record(raw, "event template", ["body"]).body;
		if (typeof body !== "string") { throw new CommandError("Expected a template body"); }
		return encodeOverride(body, true);
	}
	return raw;
}

function settingValue(field: string, raw: unknown, cli: boolean): Value {
	if (field === PLUGIN_NOTIFICATIONS) {
		try { return JSON.stringify(choices(raw)); } catch { throw new CommandError("Invalid plugin notifications"); }
	}
	if (field === PING_COORDINATES) { return pingSetting(raw, cli); }
	if (field === DEFAULT_SERVER || isChannelField(field)) {
		const channel = parseChannelSetting(raw);
		if (channel.kind === "unset") { return null; }
		if (channel.kind === "channel") { return channel.id; }
		if (channel.kind === "off" && field === INSTANCE_CHANNEL) { return "off"; }
		if (field === DEFAULT_SERVER) { throw new CommandError("Expected a quoted Discord server ID or null"); }
		throw new CommandError(`${field} needs a quoted Discord channel ID or null`);
	}
	if (field === INVITE) {
		const invite = parseInviteSetting(raw);
		if (invite.kind === "invalid") { throw new CommandError("Invalid Discord invite"); }
		return invite.kind === "invite" ? invite.code : null;
	}
	if (templateKind(field)) { raw = overrideValue(raw, cli); }
	const setting = messageSetting(field, raw);
	if (setting) {
		if (setting.problem) { throw new CommandError(setting.problem); }
		return setting.effective || null;
	}
	if (typeof raw === "boolean") { return raw; }
	if (cli && (raw === "on" || raw === "true")) { return true; }
	if (cli && (raw === "off" || raw === "false")) { return false; }
	throw new CommandError(`${field} needs true or false`);
}

// Older version 1 exports included switches for dashboard tests and artwork. See docs/compatibility.md.
const retiredFields = [
	"chat_relay.notify_debug", "chat_relay.maintenance_debug",
	"chat_relay.show_research_icons", "chat_relay.show_quality_badges",
];

export function parseSettings(owner: Owner, settings: unknown, cli = false): Edit[] {
	const edits = new Map<string, Edit>();
	for (const [key, raw] of Object.entries(record(settings, "settings"))) {
		const field = `chat_relay.${short(key).replaceAll("-", "_")}`;
		if (!cli && owner === null && retiredFields.includes(field)) { continue; }
		if (!fieldsOf(owner).includes(field) || edits.has(field)) {
			throw new CommandError(`Unknown or repeated Chat Relay setting: ${oneLine(key)}`);
		}
		const value = settingValue(field, cli && raw === "clear" ? null : raw, cli);
		edits.set(field, {owner, field, value});
	}
	return [...edits.values()];
}

/** IDs can change when a Docker cluster is recreated. Never guess between duplicate names. */
export function resolveOwner(instances: InstanceRef[], name: unknown, id?: unknown): number {
	if (name !== undefined && typeof name !== "string") { throw new CommandError("Invalid instance name"); }
	if (id !== undefined && !Number.isSafeInteger(id)) { throw new CommandError("Invalid instance ID"); }
	if (!name && id === undefined) { throw new CommandError("Instance name or ID required"); }
	const matches = instances.filter(i => (name === undefined ? i.id === id : i.name === name));
	const exact = matches.find(i => i.id === id);
	if (exact) { return exact.id; }
	if (matches.length === 1) { return matches[0].id; }
	throw new CommandError(`Missing or ambiguous instance: ${oneLine(String(name ?? id))}`);
}

/** Validate the complete document and resolve every owner before issuing a write. */
export function parseSeed(input: unknown, instances: InstanceRef[]): Edit[] {
	const data = record(input, "seed", ["version", "controller", "instances"]);
	if (data.version !== 1 && data.version !== 2) { throw new CommandError("Expected Chat Relay seed version 1 or 2"); }
	const edits = data.controller === undefined ? [] : parseSettings(null, data.controller);
	const rows = data.instances === undefined ? [] : data.instances;
	if (!Array.isArray(rows)) { throw new CommandError("Expected an instances array"); }
	const seen = new Set<number>();
	for (const item of rows) {
		const row = record(item, "instance", ["id", "name", "settings"]);
		const owner = resolveOwner(instances, row.name, row.id);
		if (seen.has(owner)) { throw new CommandError(`Duplicate instance ${owner}`); }
		seen.add(owner);
		edits.push(...parseSettings(owner, row.settings));
	}
	return edits;
}

/**
 * The plugin events that a seed changes. An event that it does not mention keeps its saved choice, because
 * without one the default of its plugin applies.
 */
export function importedChoices(saved: unknown, seed: unknown): Choices {
	const merged = {...choices(saved), ...choices(seed)};
	const places = usedPlaces(merged);
	if (places > MAX_PLUGIN_NOTICES) {
		throw new CommandError(
			`The saved and imported plugin notifications need ${places} places. There are ${MAX_PLUGIN_NOTICES}.`,
		);
	}
	return changedChoices(saved, merged);
}
