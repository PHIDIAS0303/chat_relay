import type {ControllerConfig, ControllerConfigFields} from "@clusterio/lib";
import {TemplateSaveRequest} from "./templateSave.js";
import {PLUGIN_TEMPLATES, pluginTemplates} from "./pluginTemplates.js";
import {TEMPLATES} from "./templates.js";
import {NOTICES} from "../index.js";
import {parseChannelSetting} from "./channels.js";
import {changedChoices, choices, PLUGIN_NOTIFICATIONS, type Choices} from "./pluginSettings.js";
import {
	CONTROLLER_FIELDS, PING_COORDINATES, PING_MAPS, TEMPLATE, TOKEN, messageSetting, valueOf,
	DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, DEFAULT_SERVER, INSTANCE_CHANNEL, INSTANCE_MAINTENANCE,
	NOTICE_FIELDS, SEPARATE_MAINTENANCE, TO_DISCORD, TO_GAME, keyOf, valuesOf, type Edit, type Owner, type Value,
} from "./settings.js";

export const templateFields = [TEMPLATE, ...Object.values(TEMPLATES).map(t => t.field), PLUGIN_TEMPLATES];

export function templateRequest(fields: TemplateSaveRequest["fields"], saved: ReviewedSettings["savedOf"]) {
	const changed = templateFields.filter(key => Object.hasOwn(fields, key));
	if (!changed.length) { return null; }
	const expected = Object.fromEntries([TEMPLATE, ...changed].map(key => {
		const value = saved(null, key);
		return [key, typeof value === "string" ? value : null];
	}));
	return new TemplateSaveRequest(fields, expected);
}

function conflict(): never {
	throw new Error("Templates changed since your edit. Reload and review before applying.");
}

function mergeTemplates(base: unknown, draft: unknown, latest: unknown) {
	const before = pluginTemplates(base);
	const next = pluginTemplates(draft);
	const current = pluginTemplates(latest);
	for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
		if (JSON.stringify(before[key]) === JSON.stringify(next[key])) { continue; }
		if (JSON.stringify(before[key]) !== JSON.stringify(current[key])) { conflict(); }
		if (next[key]) { current[key] = next[key]; } else { delete current[key]; }
	}
	return Object.keys(current).length ? JSON.stringify(pluginTemplates(current)) : "";
}

/** Same staging rules and control access as Clusterio's controller settings, limited to this dashboard. */
export function applyTemplateSave(config: ControllerConfig, request: TemplateSaveRequest) {
	const fields = {...request.fields};
	const touched = templateFields.filter(key => Object.hasOwn(fields, key));
	if (!touched.length) { throw new Error("Expected template changes"); }
	for (const key of new Set([TEMPLATE, ...touched])) {
		const current = valueOf(config.get(key as keyof ControllerConfigFields, "control"));
		const before = request.expected[key];
		if (key === PLUGIN_TEMPLATES) {
			fields[key] = mergeTemplates(before, fields[key], current);
		} else if (before !== current) { conflict(); }
		if (Object.hasOwn(fields, key)) {
			const problem = messageSetting(key, fields[key])?.problem;
			if (problem) { throw new Error(problem); }
		}
	}

	try {
		for (const [name, value] of Object.entries(fields)) {
			if (!CONTROLLER_FIELDS.includes(name) && name !== TOKEN) { throw new Error("Unexpected setting"); }
			const field = name as keyof ControllerConfigFields;
			if (typeof value === "string") {
				config.stage(field, value, "control");
			} else if (name === PLUGIN_NOTIFICATIONS) {
				for (const [prop, choice] of Object.entries(value)) {
					config.stageProp(field, prop, choice, "control");
				}
			} else { throw new Error("Expected a setting value"); }
		}
		config.commitStaging();
	} finally {
		config.revertStaging();
	}
	return fields[PLUGIN_TEMPLATES] as string || null;
}

// A button selects a complete state even when only one underlying setting changes.
const routingFields = [SEPARATE_MAINTENANCE, PLUGIN_NOTIFICATIONS, ...NOTICE_FIELDS];
const routePairs = Object.values(NOTICES).map(({maintenanceField, bothField}) => [maintenanceField, bothField]);

const fieldsOf = (notice: typeof NOTICES[keyof typeof NOTICES]) => [
	notice.field, notice.maintenanceField, notice.bothField,
];
const groups = [
	[TO_DISCORD, TO_GAME],
	[PING_COORDINATES, PING_MAPS],
	[...fieldsOf(NOTICES.JOIN), ...fieldsOf(NOTICES.LEAVE)],
	...Object.values(NOTICES).filter(n => n !== NOTICES.JOIN && n !== NOTICES.LEAVE).map(fieldsOf),
];

export const editsRouting = (changed: (field: string) => boolean) => routingFields.some(changed);

/** Every field of the choices that a change touches. They are reviewed, and checked, together. */
export function affectedFields(changed: (field: string) => boolean) {
	return groups.filter(group => group.some(changed)).flat();
}

/** The edits, what was read last, and the stored values that the routing edits were made on. */
export interface ReviewState {
	readonly saved: ReadonlyMap<string, Value> | null;
	readonly edits: ReadonlyMap<string, Edit>;
	readonly modeBase: Value;
	readonly noticeBase: Value;
	readonly routeBase: ReadonlyMap<string, Value>;
}

export interface ReviewedSettings {
	/** Whether a setting of the controller has an edit. */
	changed: (field: string) => boolean;
	readonly routingEdited: boolean;
	/** The controller fields that must still hold what was reviewed. */
	readonly pending: readonly string[];
	savedOf: (owner: Owner, field: string) => Value;
	/** The edit when there is one, the stored value otherwise. */
	get: (owner: Owner, field: string) => Value;
}

/** The settings as the page shows them. A save compares these with what is stored by then. */
export function reviewedSettings({saved, edits, modeBase, noticeBase, routeBase}: ReviewState): ReviewedSettings {
	const changed = (field: string) => edits.has(keyOf(null, field));
	const pending = affectedFields(changed);
	const routingEdited = editsRouting(changed);

	const savedOf = (owner: Owner, field: string): Value => {
		const key = keyOf(owner, field);
		// A changed instance list reloads controller settings too. Preserve the reviewed event delta.
		if (field === SEPARATE_MAINTENANCE && routingEdited) { return modeBase; }
		if (field === PLUGIN_NOTIFICATIONS && edits.has(key)) { return noticeBase; }
		if (owner === null && pending.includes(field)) { return routeBase.get(field) ?? null; }
		return saved?.get(key) ?? null;
	};
	const get = (owner: Owner, field: string): Value => {
		const edit = edits.get(keyOf(owner, field));
		return edit ? edit.value : savedOf(owner, field);
	};
	return {changed, routingEdited, pending, savedOf, get};
}

/** Throws when the routing mode, or a choice that was edited, is no longer what was reviewed. */
export function verifyReviewed(reviewed: ReviewedSettings, latest: ReadonlyMap<string, Value>) {
	const {routingEdited, pending, savedOf} = reviewed;
	const differs = (field: string) => latest.get(keyOf(null, field)) !== savedOf(null, field);
	if (routingEdited && differs(SEPARATE_MAINTENANCE)) {
		throw new Error("Notification routing mode changed. Reload the dashboard and review again.");
	}
	if (pending.some(differs)) {
		throw new Error("Chat or notification settings changed. Reload the dashboard and review again.");
	}
}

/**
 * The plugin notices once `patch` is stored on top of what another admin stored since the review.
 * Throws when both changed the same event.
 */
export function mergeNotices(base: Value, latest: unknown, patch: Choices): string {
	const current = choices(latest);
	const concurrent = changedChoices(base, current);
	if (Object.keys(patch).some(key => key in concurrent)) {
		throw new Error("Plugin notification settings changed. Reload the dashboard and review again.");
	}
	return JSON.stringify(choices({...current, ...patch}));
}

/** One controller write: only the reviewed changes, their paired routing bits and the changed plugin notices. */
export function controllerUpdate(
	{changed, get}: ReviewedSettings, fields: Record<string, string>, patch?: Choices,
): Record<string, string | Choices> {
	const paired = routePairs.filter(pair => pair.some(changed)).flat();
	return {
		...fields,
		...Object.fromEntries(paired.map(field => [field, String(get(null, field) === true)])),
		...patch && {[PLUGIN_NOTIFICATIONS]: patch},
	};
}

/** Whether maintenance channels matter too, for each scope whose channels the save relies on. */
export type ChannelScopes = ReadonlyMap<"host" | "instance", boolean>;

// Re-read only the scopes used by enabled alerts in the confirmation. Maintenance also
// depends on the regular channel's server, or the saved server when regular is empty.
export function reviewScopes({changed, get}: ReviewedSettings, plugins?: Choices): ChannelScopes {
	const separate = get(null, SEPARATE_MAINTENANCE) === true;
	const scopes = new Map<"host" | "instance", boolean>();
	function include(scope: "host" | "instance", maintenance: boolean) {
		scopes.set(scope, scopes.get(scope) === true || (separate && maintenance));
	}
	for (const item of Object.values(NOTICES)) {
		if (fieldsOf(item).some(changed) && get(null, item.field)) {
			include(item === NOTICES.HOST ? "host" : "instance", get(null, item.maintenanceField) === true);
		}
	}
	// The mode moves plugin events that nobody edited, and the review names their channels.
	if (changed(SEPARATE_MAINTENANCE)) { include("instance", true); }
	for (const option of Object.values(plugins ?? {})) {
		if (option.enabled) { include("instance", option.maintenance); }
	}
	return scopes;
}

function verifyChannel(
	{savedOf}: ReviewedSettings, values: ReadonlyMap<string, Value>, owner: Owner, field: string,
) {
	if (values.get(keyOf(owner, field)) !== savedOf(owner, field)) {
		throw new Error("Notification channels changed. Reload the dashboard and review again.");
	}
}

function verifyDefaultChannel(
	reviewed: ReviewedSettings, latest: ReadonlyMap<string, Value>, maintenance: boolean,
) {
	verifyChannel(reviewed, latest, null, DEFAULT_CHANNEL);
	if (maintenance && parseChannelSetting(reviewed.get(null, DEFAULT_CHANNEL)).kind === "unset") {
		verifyChannel(reviewed, latest, null, DEFAULT_SERVER);
	}
}

/** The default channels, for host notices and for a cluster without instances. */
export function verifyDefaultChannels(
	reviewed: ReviewedSettings, latest: ReadonlyMap<string, Value>, scopes: ChannelScopes, hasInstances: boolean,
) {
	for (const [scope, maintenance] of scopes) {
		if (scope === "instance" && hasInstances) { continue; }
		verifyDefaultChannel(reviewed, latest, maintenance);
		if (maintenance) { verifyChannel(reviewed, latest, null, DEFAULT_MAINTENANCE); }
	}
}

/** The channels of one instance, and the defaults only where it inherits them. */
export function verifyInstanceChannels(
	reviewed: ReviewedSettings, latest: ReadonlyMap<string, Value>, maintenance: boolean, id: number, config: unknown,
) {
	const current = new Map(valuesOf(id, config));
	verifyChannel(reviewed, current, id, INSTANCE_CHANNEL);
	const regular = parseChannelSetting(reviewed.get(id, INSTANCE_CHANNEL));
	if (regular.kind === "unset") { verifyDefaultChannel(reviewed, latest, maintenance); }
	if (!maintenance || regular.kind === "off") { return; }
	verifyChannel(reviewed, current, id, INSTANCE_MAINTENANCE);
	if (parseChannelSetting(reviewed.get(id, INSTANCE_MAINTENANCE)).kind === "unset") {
		verifyChannel(reviewed, latest, null, DEFAULT_MAINTENANCE);
	}
}
