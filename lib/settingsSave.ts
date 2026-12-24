import {ValidationError, type ControllerConfig, type ControllerConfigFields} from "@clusterio/lib";
import {TemplateSaveRequest} from "./templateSave.js";
import {PLUGIN_TEMPLATES, pluginTemplates} from "./pluginTemplates.js";
import {TEMPLATES} from "./templates.js";
import {NOTICES} from "../index.js";
import {parseChannelSetting} from "./channels.js";
import {changedChoices, choices, PLUGIN_NOTIFICATIONS, type Choices} from "./pluginSettings.js";
import {
	CONTROLLER_FIELDS, PING_COORDINATES, PING_MAPS, TEMPLATE, TOKEN, isChannelField, messageSetting, reviewLabel,
	DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, DEFAULT_ROW_NAME, DEFAULT_SERVER, INSTANCE_CHANNEL, INSTANCE_MAINTENANCE,
	NOTICE_FIELDS, SEPARATE_MAINTENANCE, TO_DISCORD, TO_GAME, keyOf, valuesOf, withEdit,
	type Edit, type Owner, type Value,
} from "./settings.js";

const templateFields = [TEMPLATE, ...Object.values(TEMPLATES).map(t => t.field), PLUGIN_TEMPLATES];

// Two admins may change different plugin events at the same time, so these are merged by event.
const mergedFields: readonly string[] = [PLUGIN_NOTIFICATIONS, PLUGIN_TEMPLATES];

/** The controller write with what was reviewed for it. Null for a token alone: nobody can read one to compare. */
export function templateRequest(fields: TemplateSaveRequest["fields"], saved: ReviewedSettings["savedOf"]) {
	const written = (field: string) => Object.hasOwn(fields, field);
	const relied = [...affectedFields(written), ...mergedFields.filter(written)];
	if (!relied.length) { return null; }
	return new TemplateSaveRequest(fields, Object.fromEntries(relied.map(field => [field, saved(null, field)])));
}

const REVIEW_AGAIN = "Your edits are kept. Review them again.";

/** Refuse a save because of these settings, as the page names them. Never include a value. */
function refuse(settings: readonly Setting[], nameOf: (owner: Owner) => string, next = REVIEW_AGAIN): never {
	const names = new Set(settings.map(({owner, field}) => (
		isChannelField(field) ? `${nameOf(owner)} · ${reviewLabel(field)}` : reviewLabel(field)
	)));
	throw new ValidationError(`Changed since your review: ${[...names].join(", ")}. ${next}`);
}

/** Throws when a setting that the review relied on is no longer what was reviewed. */
export function verifyExpected({fields, expected}: TemplateSaveRequest, latest: ReadonlyMap<string, Value>) {
	// A tab from before an update does not send what was reviewed for every write. Another review cannot help it.
	if (Object.keys(fields).some(field => field !== TOKEN && !Object.hasOwn(expected, field))) {
		throw new ValidationError("This page is older than the controller. Nothing was saved. Reload the dashboard.");
	}
	const changed = Object.keys(expected)
		.filter(field => !mergedFields.includes(field) && expected[field] !== latest.get(keyOf(null, field)));
	if (changed.length) { refuse(changed.map(field => ({owner: null, field})), () => DEFAULT_ROW_NAME); }
}

function mergeTemplates(base: unknown, draft: unknown, latest: unknown) {
	const before = pluginTemplates(base);
	const next = pluginTemplates(draft);
	const current = pluginTemplates(latest);
	for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
		if (JSON.stringify(before[key]) === JSON.stringify(next[key])) { continue; }
		if (JSON.stringify(before[key]) !== JSON.stringify(current[key])) {
			throw new ValidationError(`The template for ${key} changed. Reload the dashboard and review again.`);
		}
		if (next[key]) { current[key] = next[key]; } else { delete current[key]; }
	}
	return Object.keys(current).length ? JSON.stringify(pluginTemplates(current)) : "";
}

/** Same staging rules and control access as Clusterio's controller settings, limited to this dashboard. */
export function applyTemplateSave(config: ControllerConfig, request: TemplateSaveRequest) {
	const fields = {...request.fields};
	if (Object.keys(fields).some(name => !CONTROLLER_FIELDS.includes(name) && name !== TOKEN)) {
		throw new Error("Unexpected setting");
	}
	const latest = new Map(valuesOf(null, config.toRemote("control")));
	verifyExpected(request, latest);
	const before = (field: string) => request.expected[field] ?? null;
	const current = (field: string) => latest.get(keyOf(null, field)) ?? null;
	if (PLUGIN_NOTIFICATIONS in fields) {
		mergeNotices(
			before(PLUGIN_NOTIFICATIONS), current(PLUGIN_NOTIFICATIONS), choices(fields[PLUGIN_NOTIFICATIONS]),
		);
	}
	if (PLUGIN_TEMPLATES in fields) {
		fields[PLUGIN_TEMPLATES] = mergeTemplates(
			before(PLUGIN_TEMPLATES), fields[PLUGIN_TEMPLATES], current(PLUGIN_TEMPLATES),
		);
	}
	for (const [name, value] of Object.entries(fields)) {
		const problem = messageSetting(name, value)?.problem;
		if (problem) { throw new Error(problem); }
	}

	try {
		for (const [name, value] of Object.entries(fields)) {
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

const fieldsOf = (notice: typeof NOTICES[keyof typeof NOTICES]): string[] => [
	notice.field, notice.maintenanceField, notice.bothField,
];
// Settings that are reviewed together. `shownWithEdit` says which of them a refused draft keeps.
const groups = [
	[TO_DISCORD, TO_GAME],
	[PING_COORDINATES, PING_MAPS],
	[...fieldsOf(NOTICES.JOIN), ...fieldsOf(NOTICES.LEAVE)],
	...Object.values(NOTICES).filter(n => n !== NOTICES.JOIN && n !== NOTICES.LEAVE).map(fieldsOf),
];

/**
 * Whether the review of an edit in the same group also showed the value of this field as chosen. One control sets
 * both chat directions, and one sets an alert with its destination. A destination shows only while it is in use.
 * Ping coordinates and maps have a control each, so an edit of one says nothing about the other.
 */
function shownWithEdit(field: string, get: ReviewedSettings["get"]) {
	if (field === TO_DISCORD || field === TO_GAME) { return true; }
	const notice = Object.values(NOTICES).find(item => fieldsOf(item).includes(field));
	if (!notice) { return false; }
	return field === notice.field || (get(null, notice.field) === true && get(null, SEPARATE_MAINTENANCE) === true);
}

export const editsRouting = (changed: (field: string) => boolean) => routingFields.some(changed);

/**
 * Every controller setting that a save with these changes relies on: the changed ones, and what
 * is reviewed with them. An unrelated setting is never among them, so it cannot stop the save.
 */
export function affectedFields(changed: (field: string) => boolean): string[] {
	return [...new Set([
		...editsRouting(changed) ? [SEPARATE_MAINTENANCE] : [],
		...templateFields.some(changed) ? [TEMPLATE] : [],
		...groups.filter(group => group.some(changed)).flat(),
		...CONTROLLER_FIELDS.filter(field => changed(field) && !mergedFields.includes(field)),
	])];
}

type Setting = Pick<Edit, "owner" | "field">;

/** The edits, what was read last, and the stored values that the edits were made on. */
export interface ReviewState {
	readonly saved: ReadonlyMap<string, Value> | null;
	readonly edits: ReadonlyMap<string, Edit>;
	/** By key, for each edit and what is reviewed with it. */
	readonly base: ReadonlyMap<string, Value>;
}

export interface ReviewedSettings {
	readonly edits: ReadonlyMap<string, Edit>;
	/** Whether a setting of the controller has an edit. */
	changed: (field: string) => boolean;
	/** The settings that must still hold what was reviewed. */
	readonly pending: readonly Setting[];
	savedOf: (owner: Owner, field: string) => Value;
	/** The edit when there is one, the stored value otherwise. */
	get: (owner: Owner, field: string) => Value;
}

/** The settings as the page shows them. A save compares these with what is stored by then. */
export function reviewedSettings({saved, edits, base}: ReviewState): ReviewedSettings {
	const changed = (field: string) => edits.has(keyOf(null, field));
	const pending: Setting[] = [
		...affectedFields(changed).map(field => ({owner: null, field})),
		...[...edits.values()].filter(edit => edit.owner !== null),
	];
	const relied = new Set([...edits.keys(), ...pending.map(({owner, field}) => keyOf(owner, field))]);

	const savedOf = (owner: Owner, field: string): Value => {
		const key = keyOf(owner, field);
		// A changed instance list reads the settings again. Do not rebase a draft on somebody else's value.
		return (relied.has(key) ? base : saved)?.get(key) ?? null;
	};
	const get = (owner: Owner, field: string): Value => {
		const edit = edits.get(keyOf(owner, field));
		return edit ? edit.value : savedOf(owner, field);
	};
	return {edits, changed, pending, savedOf, get};
}

/**
 * The edits, made on `latest` instead of on what was reviewed. What the review showed with
 * an edit stays too. What is stored by now is no edit any more.
 */
export function rebaseEdits(
	edits: ReadonlyMap<string, Edit>, {pending, get, savedOf}: ReviewedSettings, latest: ReadonlyMap<string, Value>,
) {
	return pending.reduce((next, {owner, field}) => {
		const key = keyOf(owner, field);
		const shown = shownWithEdit(field, get) ? {owner, field, value: savedOf(owner, field)} : undefined;
		const edit = edits.get(key) ?? shown;
		return edit ? withEdit(next, latest.get(key) ?? null, edit) : next;
	}, edits);
}

/** Throws with the names of the settings that are no longer what was reviewed. */
export function verifyReviewed(
	reviewed: ReviewedSettings, latest: ReadonlyMap<string, Value>, nameOf: (owner: Owner) => string,
) {
	const {edits, pending, savedOf} = reviewed;
	const changed = pending.filter(({owner, field}) => latest.get(keyOf(owner, field)) !== savedOf(owner, field));
	if (!changed.length) { return; }
	const left = rebaseEdits(edits, reviewed, latest).size;
	refuse(changed, nameOf, left ? REVIEW_AGAIN : "Nothing is left to save.");
}

/**
 * The plugin notices once `patch` is stored on top of what another admin stored since the review.
 * Throws when both changed the same event.
 */
export function mergeNotices(base: Value, latest: unknown, patch: Choices): string {
	const current = choices(latest);
	const concurrent = changedChoices(base, current);
	const both = Object.keys(patch).filter(key => key in concurrent);
	if (both.length) {
		throw new ValidationError(
			`Plugin notifications changed: ${both.join(", ")}. Reload the dashboard and review again.`,
		);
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
		throw new ValidationError(`Notification channels changed. ${REVIEW_AGAIN}`);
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
