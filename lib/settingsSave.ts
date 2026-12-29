import {ValidationError, type ControllerConfig, type ControllerConfigFields} from "@clusterio/lib";
import {ControllerSettingsSaveRequest, InstanceSettingsSaveRequest, type ReviewedRoute} from "./settingsMessages.js";
import {PLUGIN_TEMPLATES, pluginTemplates} from "./pluginTemplates.js";
import {TEMPLATES} from "./templates.js";
import {NOTICES} from "../index.js";
import {parseChannelSetting} from "./channels.js";
import {changedChoices, choices, PLUGIN_NOTIFICATIONS, type Choices} from "./pluginSettings.js";
import {
	CONTROLLER_FIELDS, INSTANCE_FIELDS, PING_COORDINATES, PING_MAPS, TEMPLATE, TOKEN,
	fieldsOf, isChannelField, messageSetting,
	DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, DEFAULT_ROW_NAME, DEFAULT_SERVER, INSTANCE_CHANNEL, INSTANCE_MAINTENANCE,
	NOTICE_FIELDS, SEPARATE_MAINTENANCE, TO_DISCORD, TO_GAME, keyOf, reviewLabel, valuesOf, withEdit,
	type Edit, type Owner, type Value,
} from "./settings.js";

const templateFields = [TEMPLATE, ...Object.values(TEMPLATES).map(t => t.field), PLUGIN_TEMPLATES];

// Two admins may change different plugin events at the same time, so these are merged by event.
const mergedFields: readonly string[] = [PLUGIN_NOTIFICATIONS, PLUGIN_TEMPLATES];

/** Changing the routing mode can move even plugin alerts that the admin did not edit. */
function compareWhole(field: string, modeChanged: boolean) {
	return !mergedFields.includes(field) || (modeChanged && field === PLUGIN_NOTIFICATIONS);
}

/** A token alone still uses the write-only Clusterio request. Nobody can read a token to compare. */
export function controllerSettingsRequest(
	fields: ControllerSettingsSaveRequest["fields"], saved: ReviewedSettings["savedOf"],
	channels: readonly Setting[] = [],
) {
	const relied = affectedFields(null, field => Object.hasOwn(fields, field));
	if (!relied.length) { return null; }
	const expected = Object.fromEntries(relied.map(field => [field, saved(null, field)]));
	const routes = new Map<number, ReviewedRoute>();
	for (const {owner, field} of channels) {
		if (owner === null) {
			expected[field] = saved(null, field);
		} else {
			const route = routes.get(owner) ?? {instanceId: owner, expected: {}};
			route.expected[field] = saved(owner, field);
			routes.set(owner, route);
		}
	}
	const request = new ControllerSettingsSaveRequest(fields, expected);
	if (routes.size) { request.routes = [...routes.values()]; }
	return request;
}

export function instanceSettingsRequest(
	owner: number, fields: Record<string, string>, saved: ReviewedSettings["savedOf"],
) {
	return new InstanceSettingsSaveRequest(owner, fields, Object.fromEntries(
		Object.keys(fields).map(field => [field, saved(owner, field)]),
	));
}

/** Report the values Clusterio actually stored. valuesOf deliberately excludes the bot token. */
export function storedSettings(owner: Owner, fields: object, config: unknown): Record<string, Value> {
	const values = new Map(valuesOf(owner, config));
	return Object.fromEntries(fieldsOf(owner).filter(field => Object.hasOwn(fields, field))
		.map(field => [field, values.get(keyOf(owner, field)) ?? null]));
}

const REVIEW_AGAIN = "Review any remaining edits.";

/** Refuse a save because of these settings, as the page names them. Never include a value. */
function refuse(settings: readonly Setting[], nameOf: (owner: Owner) => string, next = REVIEW_AGAIN): never {
	const names = new Set(settings.map(({owner, field}) => (
		isChannelField(field) ? `${nameOf(owner)} · ${reviewLabel(field)}` : reviewLabel(field)
	)));
	throw new ValidationError(`Changed since your review: ${[...names].join(", ")}. ${next}`);
}

/** Throws when a setting that the review relied on is no longer what was reviewed. */
export function verifyExpected({fields, expected}: ControllerSettingsSaveRequest, latest: ReadonlyMap<string, Value>) {
	// A dashboard through 2.2.1 never sends this request. Only a tab of a development build after it can leave out
	// what was reviewed, and another review cannot help it. See docs/compatibility.md.
	const modeChanged = Object.hasOwn(fields, SEPARATE_MAINTENANCE);
	if ((modeChanged && routingFields.some(field => !Object.hasOwn(expected, field)))
		|| Object.keys(fields).some(field => field !== TOKEN && !Object.hasOwn(expected, field))) {
		throw new ValidationError("This page is older than the controller. Nothing was saved. Reload the dashboard.");
	}
	const changed = Object.keys(expected)
		.filter(field => compareWhole(field, modeChanged) && expected[field] !== latest.get(keyOf(null, field)));
	if (changed.length) { refuse(changed.map(field => ({owner: null, field})), () => DEFAULT_ROW_NAME); }
}

/** A route is checked both when editing it directly and when confirming where an alert will go. */
export function verifyRoute(
	{instanceId, expected}: ReviewedRoute, name: string, config: unknown, fields: Record<string, string> = {},
) {
	if (Object.keys(expected).some(field => !INSTANCE_FIELDS.includes(field))
		|| Object.keys(fields).some(field => !Object.hasOwn(expected, field))) {
		throw new ValidationError("Expected a reviewed Chat Relay channel for each instance setting.");
	}
	const latest = new Map(valuesOf(instanceId, config));
	const changed = Object.keys(expected).filter(field => expected[field] !== latest.get(keyOf(instanceId, field)));
	if (changed.length) { refuse(changed.map(field => ({owner: instanceId, field})), () => name); }
}

/** What cannot be used of a value that an admin sent is a refusal, and not a failure of the controller. */
function readSent<T>(read: (value: unknown) => T, value: unknown): T {
	try {
		return read(value);
	} catch (error) {
		throw new ValidationError(error instanceof Error ? error.message : "Invalid setting", {cause: error});
	}
}

function mergeTemplates(base: unknown, draft: unknown, latest: unknown, mode: "save" | "review") {
	// First, so that damaged stored data is our failure and not blamed on the admin who read the same.
	const current = pluginTemplates(latest);
	const before = readSent(pluginTemplates, base);
	const next = readSent(pluginTemplates, draft);
	for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
		if (JSON.stringify(before[key]) === JSON.stringify(next[key])) { continue; }
		if (mode === "save" && JSON.stringify(before[key]) !== JSON.stringify(current[key])) {
			throw new ValidationError(`The template for ${key} changed. ${REVIEW_AGAIN}`);
		}
		if (next[key]) { current[key] = next[key]; } else { delete current[key]; }
	}
	return Object.keys(current).length ? JSON.stringify(readSent(pluginTemplates, current)) : "";
}

/** Same staging rules and control access as Clusterio's controller settings, limited to this dashboard. */
export function applyControllerSettings(config: ControllerConfig, request: ControllerSettingsSaveRequest) {
	const fields = {...request.fields};
	if (Object.keys(fields).some(name => !CONTROLLER_FIELDS.includes(name) && name !== TOKEN)) {
		throw new ValidationError("Unexpected setting");
	}
	const latest = new Map(valuesOf(null, config.toRemote("control")));
	verifyExpected(request, latest);
	const before = (field: string) => request.expected[field] ?? null;
	const current = (field: string) => latest.get(keyOf(null, field)) ?? null;
	if (PLUGIN_NOTIFICATIONS in fields) {
		const patch = readSent(choices, fields[PLUGIN_NOTIFICATIONS]);
		mergeNotices(before(PLUGIN_NOTIFICATIONS), current(PLUGIN_NOTIFICATIONS), patch);
		// JSON text is a patch too. Staging the original string would replace every other event.
		fields[PLUGIN_NOTIFICATIONS] = patch;
	}
	if (PLUGIN_TEMPLATES in fields) {
		fields[PLUGIN_TEMPLATES] = mergeTemplates(
			before(PLUGIN_TEMPLATES), fields[PLUGIN_TEMPLATES], current(PLUGIN_TEMPLATES), "save",
		);
	}
	for (const [name, value] of Object.entries(fields)) {
		const problem = messageSetting(name, value)?.problem;
		if (problem) { throw new ValidationError(problem); }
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
			} else { throw new ValidationError("Expected a setting value"); }
		}
		config.commitStaging();
	} finally {
		config.revertStaging();
	}
	return storedSettings(null, fields, config.toRemote("control"));
}

// A button selects a complete state even when only one underlying setting changes.
const routingFields = [SEPARATE_MAINTENANCE, PLUGIN_NOTIFICATIONS, ...NOTICE_FIELDS];
const routePairs = Object.values(NOTICES).map(({maintenanceField, bothField}) => [maintenanceField, bothField]);

type Notice = typeof NOTICES[keyof typeof NOTICES];
const routeFields = (notice: Notice): string[] => [notice.field, notice.maintenanceField, notice.bothField];

/** Settings that are reviewed together. */
interface Group {
	readonly fields: readonly string[];
	/** Whether the review of an edit in the group also showed this value as chosen. A refused draft keeps it then. */
	readonly keeps: (field: string, get: ReviewedSettings["get"]) => boolean;
}

/** One control sets these alerts with their destination, but the destination shows only while it is in use. */
const alerts = (...notices: readonly Notice[]): Group => ({
	fields: notices.flatMap(routeFields),
	keeps: (field, get) => notices.some(notice => field === notice.field || (
		routeFields(notice).includes(field) && get(null, notice.field) === true
			&& get(null, SEPARATE_MAINTENANCE) === true
	)),
});

const groups: readonly Group[] = [
	// One control sets both directions.
	{fields: [TO_DISCORD, TO_GAME], keeps: () => true},
	// Each has its own control, so an edit of one says nothing about the other.
	{fields: [PING_COORDINATES, PING_MAPS], keeps: () => false},
	alerts(NOTICES.JOIN, NOTICES.LEAVE),
	...Object.values(NOTICES).filter(n => n !== NOTICES.JOIN && n !== NOTICES.LEAVE).map(notice => alerts(notice)),
];

/**
 * Every setting of one config whose reviewed value a save with these changes needs: the changed ones, and what is
 * reviewed with them. An unrelated setting is never among them, so it cannot stop the save. Neither is the token,
 * which nobody can read.
 */
export function affectedFields(owner: Owner, changed: (field: string) => boolean): string[] {
	const edited = fieldsOf(owner).filter(changed);
	if (owner !== null) { return edited; }
	return [...new Set([
		...routingFields.some(changed) ? [SEPARATE_MAINTENANCE] : [],
		...changed(SEPARATE_MAINTENANCE) ? [PLUGIN_NOTIFICATIONS, ...NOTICE_FIELDS] : [],
		...templateFields.some(changed) ? [TEMPLATE] : [],
		...groups.flatMap(({fields}) => (fields.some(changed) ? fields : [])),
		...edited,
	])];
}

export type Setting = Pick<Edit, "owner" | "field">;

/** The edits, what was read last, and the stored values that the edits were made on. */
export interface ReviewState {
	readonly saved: ReadonlyMap<string, Value> | null;
	readonly edits: ReadonlyMap<string, Edit>;
	/** By key, for each edit and what is reviewed with it. */
	readonly base: ReadonlyMap<string, Value>;
}

export type SettingsDraft = Pick<ReviewState, "base" | "edits">;

export interface ReviewedSettings extends SettingsDraft {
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
	const owners = new Set([...edits.values()].map(edit => edit.owner));
	const affected = [...owners].flatMap(owner => (
		affectedFields(owner, field => edits.has(keyOf(owner, field))).map((field): Setting => ({owner, field}))
	));
	const pending = affected.filter(({field}) => compareWhole(field, changed(SEPARATE_MAINTENANCE)));
	const relied = new Set(affected.map(({owner, field}) => keyOf(owner, field)));

	const savedOf = (owner: Owner, field: string): Value => {
		const key = keyOf(owner, field);
		// A changed instance list reads the settings again. Do not rebase a draft on somebody else's value.
		return (relied.has(key) ? base : saved)?.get(key) ?? null;
	};
	const get = (owner: Owner, field: string): Value => {
		const edit = edits.get(keyOf(owner, field));
		return edit ? edit.value : savedOf(owner, field);
	};
	return {base, edits, changed, pending, savedOf, get};
}

/**
 * The edits, made on `latest` instead of on what was reviewed. What the review showed with
 * an edit stays too. What is stored by now is no edit any more.
 */
export function rebaseEdits(
	edits: ReadonlyMap<string, Edit>, {pending, get, savedOf, changed}: ReviewedSettings,
	latest: ReadonlyMap<string, Value>,
) {
	return pending.reduce((next, {owner, field}) => {
		const key = keyOf(owner, field);
		// A mode change reviews every alert but must never reapply untouched alerts on retry.
		const shown = groups.some(({fields, keeps}) => (
			fields.includes(field) && fields.some(changed) && keeps(field, get)
		));
		const edit = edits.get(key) ?? (shown && {owner, field, value: savedOf(owner, field)});
		return edit ? withEdit(next, latest.get(key) ?? null, edit) : next;
	}, edits);
}

/** Move just the edited events onto the current settings. A new review must not undo unrelated edits. */
export function rebaseDraft(
	reviewed: ReviewedSettings, latest: ReadonlyMap<string, Value>, draft: SettingsDraft = reviewed,
): SettingsDraft {
	const base = new Map(draft.base);
	// An explicit event edit still needs its original base until it has been merged below.
	const pending = reviewed.pending.filter(({owner, field}) => (
		latest.has(keyOf(owner, field)) && !(field === PLUGIN_NOTIFICATIONS && reviewed.changed(field))
	));
	for (const {owner, field} of pending) {
		const key = keyOf(owner, field);
		base.set(key, latest.get(key) ?? null);
	}
	let edits = rebaseEdits(draft.edits, {...reviewed, pending}, latest);
	for (const field of mergedFields) {
		const key = keyOf(null, field);
		const edit = edits.get(key);
		const current = latest.get(key);
		if (!edit || !reviewed.changed(field) || current === undefined) { continue; }
		const before = reviewed.savedOf(null, field);
		if (before === current) { continue; }
		try {
			const value = field === PLUGIN_NOTIFICATIONS
				? JSON.stringify(choices({...choices(current), ...changedChoices(before, edit.value)}))
				: mergeTemplates(before, edit.value, current, "review") || null;
			// Compare canonical wording, but keep the stored text as the basis for the next save.
			const stored = field === PLUGIN_TEMPLATES ? messageSetting(field, current)?.effective || null : current;
			edits = withEdit(edits, stored, {...edit, value});
			base.set(key, current);
		} catch {
			// Damaged storage or an over-capacity merge cannot be accepted as the basis of a new write.
			// Keep this draft and its original comparison together until the error is resolved.
		}
	}
	return {base, edits};
}

/** Throws with the names of the `settings` that are no longer what was reviewed. */
export function verifyReviewed(
	reviewed: ReviewedSettings, settings: readonly Setting[], latest: ReadonlyMap<string, Value>,
	nameOf: (owner: Owner) => string,
) {
	const {savedOf} = reviewed;
	const changed = settings.filter(({owner, field}) => latest.get(keyOf(owner, field)) !== savedOf(owner, field));
	if (!changed.length) { return; }
	const left = rebaseDraft(reviewed, latest).edits.size;
	refuse(changed, nameOf, left ? "Your edits are kept. Review them again." : "Nothing is left to save.");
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
			`Plugin notifications changed: ${both.join(", ")}. ${REVIEW_AGAIN}`,
		);
	}
	return JSON.stringify(readSent(choices, {...current, ...patch}));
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
		const moved = changed(SEPARATE_MAINTENANCE) && get(null, item.maintenanceField);
		if ((moved || routeFields(item).some(changed)) && get(null, item.field)) {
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

const ofController = (...fields: string[]): Setting[] => fields.map(field => ({owner: null, field}));
const isUnset = ({get}: ReviewedSettings, owner: Owner, field: string) => (
	parseChannelSetting(get(owner, field)).kind === "unset"
);

function defaultChannel(reviewed: ReviewedSettings, maintenance: boolean) {
	return maintenance && isUnset(reviewed, null, DEFAULT_CHANNEL)
		? ofController(DEFAULT_CHANNEL, DEFAULT_SERVER) : ofController(DEFAULT_CHANNEL);
}

/** The channels of one instance, and the defaults only where it inherits them. */
function instanceChannels(reviewed: ReviewedSettings, maintenance: boolean, owner: number): Setting[] {
	const regular = [
		{owner, field: INSTANCE_CHANNEL},
		...isUnset(reviewed, owner, INSTANCE_CHANNEL) ? defaultChannel(reviewed, maintenance) : [],
	];
	const off = parseChannelSetting(reviewed.get(owner, INSTANCE_CHANNEL)).kind === "off";
	if (!maintenance || off) { return regular; }
	return [
		...regular, {owner, field: INSTANCE_MAINTENANCE},
		...isUnset(reviewed, owner, INSTANCE_MAINTENANCE) ? ofController(DEFAULT_MAINTENANCE) : [],
	];
}

/** The channels that the save sends alerts to: of each instance, or the defaults for a host or without instances. */
export function reviewedChannels(
	reviewed: ReviewedSettings, scopes: ChannelScopes, instanceIds: readonly number[],
): Setting[] {
	return [...scopes].flatMap(([scope, maintenance]) => {
		if (scope === "instance" && instanceIds.length) {
			return instanceIds.flatMap(id => instanceChannels(reviewed, maintenance, id));
		}
		return [...defaultChannel(reviewed, maintenance), ...maintenance ? ofController(DEFAULT_MAINTENANCE) : []];
	});
}
