import {PLUGIN_TEMPLATES, pluginTemplates} from "./pluginTemplates.js";
import {DEFAULT_PING_MODE, parsePingMode, PING_LABELS} from "./pings.js";
import {chat} from "./events/chat.js";
import {validateTemplateOverride, validateTemplate} from "./messages.js";
import {decodeOverride} from "./templateMode.js";
import {TEMPLATES, templateForField, templateKind} from "./templates.js";
import {validateGamePrefix} from "./gameChat.js";
import {DEFAULT_GAME_PREFIX, NOTICES} from "../index.js";
import {parseChannelSetting} from "./channels.js";
import {choices, describeChoices, PLUGIN_NOTIFICATIONS, storedChoices} from "./pluginSettings.js";

/* The settings the Chat Relay page edits, as it holds them between reading and storing them. */

// The config fields the page edits. The ones of the controller are the token, the defaults
// and how lines are written; an instance has a channel of its own.
export const TOKEN = "chat_relay.discord_bot_token";
export const DEFAULT_SERVER = "chat_relay.default_server_id";
export const TO_GAME = "chat_relay.discord_to_factorio";
export const TO_DISCORD = chat.binding.direction;
export const DEFAULT_CHANNEL = "chat_relay.default_channel_id";
export const INSTANCE_CHANNEL = "chat_relay.channel_id";
export const SEPARATE_MAINTENANCE = "chat_relay.separate_maintenance_channel";
export const DEFAULT_MAINTENANCE = "chat_relay.default_maintenance_channel_id";
export const INSTANCE_MAINTENANCE = "chat_relay.maintenance_channel_id";
// One invite for the cluster: an instance has none of its own.
export const INVITE = "chat_relay.discord_invite";
export const GAME_PREFIX = "chat_relay.in_game_prefix";
export const PING_MAPS = "chat_relay.ping_maps";
export const PING_COORDINATES = "chat_relay.ping_coordinates";
export const PLAYER_CHAT = chat.binding.field;
export const DETECT_TRANSFERS = "chat_relay.detect_transfers";
export const TEMPLATE = "chat_relay.message_template";
export const INSTANCE_NOTICES = NOTICES.INSTANCE.field;

export const NOTICE_FIELDS: readonly string[] = Object.values(NOTICES).flatMap(item => [
	item.field, item.maintenanceField, item.bothField,
]);

// Preserve the export order. Player chat predates the other overrides.
const otherTemplates = Object.values(TEMPLATES).map(item => item.field).filter(field => field !== PLAYER_CHAT);

// The token is not among them: the controller never sends it out.
export const CONTROLLER_FIELDS: readonly string[] = [
	DEFAULT_SERVER, TO_GAME, TO_DISCORD, DEFAULT_CHANNEL, INVITE, GAME_PREFIX, TEMPLATE, PLAYER_CHAT,
	PING_COORDINATES, PING_MAPS, SEPARATE_MAINTENANCE, DEFAULT_MAINTENANCE,
	PLUGIN_NOTIFICATIONS, ...NOTICE_FIELDS, ...otherTemplates, PLUGIN_TEMPLATES, DETECT_TRANSFERS,
];
export const INSTANCE_FIELDS: readonly string[] = [INSTANCE_CHANNEL, INSTANCE_MAINTENANCE];

const channelFields = new Set([DEFAULT_CHANNEL, INSTANCE_CHANNEL, DEFAULT_MAINTENANCE, INSTANCE_MAINTENANCE]);
export const isChannelField = (field: string) => channelFields.has(field);

/** Whose config a field is in: an instance, or null for the controller. */
export type Owner = number | null;
/** Null is a setting that is not set. */
export type Value = string | boolean | null;

/** A value that was changed on the page and is not stored yet. */
export interface Edit {
	readonly owner: Owner;
	readonly field: string;
	readonly value: Value;
}

export const keyOf = (owner: Owner, field: string) => `${owner ?? "controller"}/${field}`;
export const fieldsOf = (owner: Owner) => (owner === null ? CONTROLLER_FIELDS : INSTANCE_FIELDS);

/** One Clusterio staged write per configuration, for the dashboard and ctl. */
export function batches(edits: Iterable<Edit>) {
	const groups = new Map<Owner, Record<string, string>>();
	for (const edit of edits) {
		const fields = groups.get(edit.owner) ?? {};
		fields[edit.field] = wireOf(edit);
		groups.set(edit.owner, fields);
	}
	return groups;
}

/** The row on the page with the channels that the other rows fall back on. */
export const DEFAULT_ROW_NAME = "Default";

/** What the page calls a setting. */
export function reviewLabel(field: string) {
	if (field === PLUGIN_TEMPLATES) { return "Plugin templates"; }
	if (field === PLUGIN_NOTIFICATIONS) { return "Plugin notifications"; }
	if (field === DETECT_TRANSFERS) { return "Detect transfers and reconnects"; }
	if (field === TOKEN) { return "Bot token"; }
	if (field === INVITE) { return "Player invite"; }
	if (field === GAME_PREFIX) { return "In-game prefix"; }
	if (field === PING_COORDINATES) { return "Ping coordinates"; }
	if (field === PING_MAPS) { return "Ping maps"; }
	if (field === TEMPLATE) { return "Message template"; }
	const template = templateForField(field);
	if (template) { return `${template.label} template`; }
	if (field === SEPARATE_MAINTENANCE) { return "Separate maintenance channel"; }
	if (field === DEFAULT_SERVER) { return "Default Discord server"; }
	if (field === TO_GAME) { return "Discord to Factorio"; }
	if (field === TO_DISCORD) { return "Factorio to Discord"; }
	if (field === DEFAULT_CHANNEL || field === INSTANCE_CHANNEL) { return "Chat channel"; }
	if (field === DEFAULT_MAINTENANCE || field === INSTANCE_MAINTENANCE) { return "Maintenance channel"; }
	for (const item of Object.values(NOTICES)) {
		if (item.field === field) { return item.label; }
		if (item.maintenanceField === field || item.bothField === field) { return `${item.label} · Destination`; }
	}
	return field;
}

/** An event's own wording and whether the shared layout goes around it. */
export function describeOverride(value: unknown) {
	if (!value) { return "Default"; }
	const {text, wrapped} = decodeOverride(String(value));
	return `${wrapped ? "Shared layout" : "Full message"} · ${text}`;
}

/** Values for the review and controller log. Never include a credential or an invite. */
export function describeValue(field: string, value: unknown): string {
	if (field === PLUGIN_TEMPLATES) { return value ? "Custom templates" : "Default"; }
	if (templateKind(field)) { return describeOverride(value); }
	if (field === PLUGIN_NOTIFICATIONS) { return describeChoices(value); }
	if (field === TOKEN || field === INVITE) { return value ? "Configured" : "Empty"; }
	if (field === GAME_PREFIX) {
		const {effective, problem} = validateGamePrefix(value);
		if (problem) { return `Invalid prefix (using ${JSON.stringify(effective)})`; }
		return effective ? JSON.stringify(effective) : "No prefix";
	}
	if (field === PING_COORDINATES) { return PING_LABELS[parsePingMode(value) ?? DEFAULT_PING_MODE]; }
	if (value === true) { return "On"; }
	if (value === false) { return "Off"; }
	if (value === null || value === undefined || value === "") {
		return INSTANCE_FIELDS.includes(field) ? "Inherit" : "Empty";
	}
	return String(value);
}

export function auditChange(owner: string, field: string, curr: unknown, prev: unknown): string | null {
	if (curr === prev || !(field === TOKEN || CONTROLLER_FIELDS.includes(field) || INSTANCE_FIELDS.includes(field))) {
		return null;
	}
	const before = describeValue(field, prev);
	const after = describeValue(field, curr);
	return JSON.stringify({owner, field, before, after: before === after ? "Replaced" : after});
}

/** A config value as the page holds it. An empty text is a setting that is not set. */
export function valueOf(raw: unknown): Value {
	if (typeof raw === "boolean") { return raw; }
	return typeof raw === "string" && raw !== "" ? raw : null;
}

/** The values of one config that the page shows, each under its key. */
export function valuesOf(owner: Owner, config: unknown): [string, Value][] {
	const fields = typeof config === "object" && config !== null ? config as Record<string, unknown> : {};
	return fieldsOf(owner).map(field => {
		if (field === PLUGIN_NOTIFICATIONS) {
			return [keyOf(owner, field), JSON.stringify(storedChoices(fields[field]))];
		}
		if (field === PING_COORDINATES) {
			return [keyOf(owner, field), parsePingMode(fields[field]) ?? DEFAULT_PING_MODE];
		}
		// Controllers through 2.1.0 lack these fields. Through 2.2.1 they lack the transfer and map switches.
		// See docs/compatibility.md.
		if (field === GAME_PREFIX && fields[field] === undefined) { return [keyOf(owner, field), DEFAULT_GAME_PREFIX]; }
		if (fields[field] === undefined) {
			if (field === TO_GAME || field === TO_DISCORD || field === DETECT_TRANSFERS || field === PING_MAPS) {
				return [keyOf(owner, field), true];
			}
			if (field.startsWith("chat_relay.both_")) { return [keyOf(owner, field), false]; }
		}
		const value = valueOf(fields[field]);
		// Legacy defaults of "off" and a cleared default have the same effect. See docs/compatibility.md.
		const clear = field === DEFAULT_CHANNEL && parseChannelSetting(value).kind === "off";
		return [keyOf(owner, field), clear ? null : value];
	});
}

/** Shared by dashboard writes, CLI edits and seed transfers. */
export function messageSetting(field: string, value: unknown) {
	if (field === PLUGIN_TEMPLATES) {
		try {
			const entries = pluginTemplates(value);
			return {effective: Object.keys(entries).length ? JSON.stringify(entries) : "", problem: undefined};
		} catch (error) {
			return {effective: "", problem: error instanceof Error ? error.message : "Invalid plugin templates"};
		}
	}
	if (field === TEMPLATE) { return validateTemplate(value); }
	const kind = templateKind(field);
	if (kind) { return validateTemplateOverride(value, kind); }
	if (field === GAME_PREFIX) { return validateGamePrefix(value); }
	return undefined;
}

/** What is sent to store a value: the config requests take text. */
export function wireOf({field, value}: Edit): string {
	if (field === PLUGIN_NOTIFICATIONS) { return JSON.stringify(choices(value)); }
	const setting = messageSetting(field, value);
	if (setting) {
		if (setting.problem) { throw new Error(setting.problem); }
		return setting.effective;
	}
	if (typeof value === "boolean") { return String(value); }
	return value ?? "";
}

/** The edits with one more value entered. A value that is the stored one again is no edit. */
export function withEdit(
	edits: ReadonlyMap<string, Edit>,
	stored: Value,
	edit: Edit,
): ReadonlyMap<string, Edit> {
	const next = new Map(edits);
	const key = keyOf(edit.owner, edit.field);

	if (edit.value === stored) {
		next.delete(key);
	} else {
		next.set(key, edit);
	}
	return next;
}

/**
 * The edits that are left after some were stored. An edit that was changed again while it was
 * being stored is still an edit.
 */
export function withoutStored(
	edits: ReadonlyMap<string, Edit>,
	stored: ReadonlyMap<string, Edit>,
): ReadonlyMap<string, Edit> {
	const next = new Map(edits);
	for (const [key, edit] of stored) {
		if (next.get(key)?.value === edit.value) { next.delete(key); }
	}
	return next;
}
