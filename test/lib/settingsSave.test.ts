import {describe, expect, it} from "vitest";

import {NOTICES} from "../../index.js";
import {PLUGIN_NOTIFICATIONS, type Choices} from "../../lib/pluginSettings.js";
import {
	DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, DEFAULT_SERVER, GAME_PREFIX, INSTANCE_CHANNEL, INSTANCE_MAINTENANCE,
	PING_COORDINATES, PING_MAPS, SEPARATE_MAINTENANCE, TO_DISCORD, TO_GAME,
	keyOf, valuesOf, withEdit, type Edit, type Owner, type Value,
} from "../../lib/settings.js";
import {
	affectedFields, controllerUpdate, editsRouting, mergeNotices, reviewedSettings, reviewScopes, verifyDefaultChannels,
	verifyInstanceChannels, verifyReviewed,
} from "../../lib/settingsSave.js";

type Config = Record<string, unknown>;

const {HOST, AUTOSAVE, JOIN, LEAVE} = NOTICES;
const REGULAR = "100000000000000010";
const OPERATIONS = "100000000000000020";
const OTHER = "100000000000000030";
const SOLAR = "100000000000000001";

const MODE_CHANGED = "Notification routing mode changed. Reload the dashboard and review again.";
const SETTINGS_CHANGED = "Chat or notification settings changed. Reload the dashboard and review again.";
const PLUGINS_CHANGED = "Plugin notification settings changed. Reload the dashboard and review again.";
const CHANNELS_CHANGED = "Notification channels changed. Reload the dashboard and review again.";

const stored: Config = {
	[SEPARATE_MAINTENANCE]: true, [DEFAULT_SERVER]: SOLAR,
	[DEFAULT_CHANNEL]: REGULAR, [DEFAULT_MAINTENANCE]: OPERATIONS,
	...Object.fromEntries(Object.values(NOTICES).flatMap(({field, maintenanceField, bothField}) => [
		[field, false], [maintenanceField, false], [bothField, false],
	])),
};
const latest = (changes: Config = {}) => new Map(valuesOf(null, {...stored, ...changes}));

/** The page after it read these configs and these values were entered on it. */
function review(
	fields: Record<string, Value>, {config = {}, instances = {}, own = {}}: {
		config?: Config; instances?: Record<number, Config>; own?: Record<number, Record<string, Value>>;
	} = {},
) {
	const saved = new Map([
		...latest(config), ...Object.entries(instances).flatMap(([id, values]) => valuesOf(Number(id), values)),
	]);
	const entered = (owner: Owner, values: Record<string, Value>) => Object.entries(values)
		.map(([field, value]): Edit => ({owner, field, value}));
	const edits = [
		...entered(null, fields), ...Object.entries(own).flatMap(([id, values]) => entered(Number(id), values)),
	].reduce<ReadonlyMap<string, Edit>>(
		(before, edit) => withEdit(before, saved.get(keyOf(edit.owner, edit.field)) ?? null, edit), new Map(),
	);
	const base = (field: string) => saved.get(keyOf(null, field)) ?? null;
	return reviewedSettings({
		saved, edits, modeBase: base(SEPARATE_MAINTENANCE), noticeBase: base(PLUGIN_NOTIFICATIONS),
		routeBase: new Map(affectedFields(field => field in fields).map(field => [field, base(field)])),
	});
}

describe("affectedFields", () => {
	it("reviews both chat directions, and joins with leaves, as one choice", () => {
		expect(affectedFields(field => field === TO_GAME)).toEqual([TO_DISCORD, TO_GAME]);
		expect(affectedFields(field => field === LEAVE.bothField)).toEqual([
			JOIN.field, JOIN.maintenanceField, JOIN.bothField, LEAVE.field, LEAVE.maintenanceField, LEAVE.bothField,
		]);
		expect(affectedFields(field => field === AUTOSAVE.field)).toEqual([
			AUTOSAVE.field, AUTOSAVE.maintenanceField, AUTOSAVE.bothField,
		]);
	});

	it("leaves out settings that are no routing choice", () => {
		const others = [DEFAULT_CHANNEL, GAME_PREFIX, PLUGIN_NOTIFICATIONS];
		expect(affectedFields(field => others.includes(field))).toEqual([]);
	});
});

describe("editsRouting", () => {
	it.each([
		[SEPARATE_MAINTENANCE, true], [PLUGIN_NOTIFICATIONS, true], [HOST.bothField, true],
		[TO_DISCORD, false], [DEFAULT_CHANNEL, false], [HOST.templateField, false],
	])("%s: %s", (edited, expected) => {
		expect(editsRouting(field => field === edited)).toBe(expected);
	});
});

describe("reviewedSettings", () => {
	const plugins = (enabled: boolean) => JSON.stringify(enabled ? {"a.b": {enabled, maintenance: false}} : {});
	const reread = new Map(valuesOf(null, {
		...stored, [SEPARATE_MAINTENANCE]: false, [AUTOSAVE.field]: true, [PLUGIN_NOTIFICATIONS]: plugins(true),
		[DEFAULT_CHANNEL]: OTHER,
	}));
	const bases = {
		modeBase: true, noticeBase: plugins(false), routeBase: new Map<string, Value>([[AUTOSAVE.field, false]]),
	};
	const state = (...edits: Edit[]) => reviewedSettings({
		...bases, saved: reread, edits: new Map(edits.map(edit => [keyOf(edit.owner, edit.field), edit])),
	});

	it("keeps the values the routing edits were made on when the configs are read again", () => {
		const {savedOf, get} = state(
			{owner: null, field: AUTOSAVE.maintenanceField, value: true},
			{owner: null, field: PLUGIN_NOTIFICATIONS, value: "{}"},
		);
		expect(savedOf(null, SEPARATE_MAINTENANCE)).toBe(true);
		expect(savedOf(null, AUTOSAVE.field)).toBe(false);
		expect(savedOf(null, AUTOSAVE.bothField)).toBeNull();
		expect(savedOf(null, PLUGIN_NOTIFICATIONS)).toBe(plugins(false));
		expect(savedOf(null, DEFAULT_CHANNEL)).toBe(OTHER);
		expect(get(null, AUTOSAVE.maintenanceField)).toBe(true);
	});

	it("shows what was read last without a routing edit", () => {
		const {savedOf, get, pending, routingEdited} = state({owner: null, field: DEFAULT_CHANNEL, value: null});
		expect({pending, routingEdited}).toEqual({pending: [], routingEdited: false});
		expect(savedOf(null, SEPARATE_MAINTENANCE)).toBe(false);
		expect(savedOf(null, AUTOSAVE.field)).toBe(true);
		expect(savedOf(null, PLUGIN_NOTIFICATIONS)).toBe(plugins(true));
		expect(get(null, DEFAULT_CHANNEL)).toBeNull();
	});

	it("holds nothing before the first read", () => {
		const {get, savedOf} = reviewedSettings({...bases, saved: null, edits: new Map()});
		expect([get(null, DEFAULT_CHANNEL), savedOf(4, INSTANCE_CHANNEL)]).toEqual([null, null]);
	});
});

describe("verifyReviewed", () => {
	it("checks Coordinates and Map together before saving either preference", () => {
		const config = {[PING_COORDINATES]: "off", [PING_MAPS]: false};
		const coordinates = review({[PING_COORDINATES]: "coordinates"}, {config});
		expect(() => verifyReviewed(coordinates, latest(config))).not.toThrow();
		expect(() => verifyReviewed(coordinates, latest({...config, [PING_MAPS]: true}))).toThrow(SETTINGS_CHANGED);
		const maps = review({[PING_MAPS]: false});
		expect(() => verifyReviewed(maps, latest({[PING_COORDINATES]: "off"}))).toThrow(SETTINGS_CHANGED);
	});

	const edited = review({[AUTOSAVE.field]: true});

	it("passes while the stored values are the reviewed ones", () => {
		expect(() => verifyReviewed(edited, latest())).not.toThrow();
	});

	it.each([AUTOSAVE.field, AUTOSAVE.maintenanceField, AUTOSAVE.bothField])(
		"stops when another admin changed %s of the edited choice", (field) => {
			expect(() => verifyReviewed(edited, latest({[field]: true}))).toThrow(SETTINGS_CHANGED);
		},
	);

	it("stops when the other chat direction or the paired notice changed", () => {
		const chat = review({[TO_GAME]: false});
		const joins = review({[JOIN.field]: true});
		expect(() => verifyReviewed(chat, latest({[TO_DISCORD]: false}))).toThrow(SETTINGS_CHANGED);
		expect(() => verifyReviewed(joins, latest({[LEAVE.field]: true}))).toThrow(SETTINGS_CHANGED);
	});

	it("allows a concurrent change to another choice", () => {
		expect(() => verifyReviewed(edited, latest({
			[HOST.field]: true, [TO_GAME]: false, [GAME_PREFIX]: "[X]", [DEFAULT_CHANNEL]: OTHER,
		}))).not.toThrow();
	});

	it("names a changed routing mode first, and only when routing was edited", () => {
		const changes = {[SEPARATE_MAINTENANCE]: false, [AUTOSAVE.field]: true, [TO_GAME]: false};
		const chat = review({[TO_DISCORD]: false});
		expect(() => verifyReviewed(edited, latest(changes))).toThrow(MODE_CHANGED);
		expect(() => verifyReviewed(chat, latest({[SEPARATE_MAINTENANCE]: false}))).not.toThrow();
		expect(() => verifyReviewed(review({[DEFAULT_CHANNEL]: OTHER}), latest(changes))).not.toThrow();
	});
});

describe("mergeNotices", () => {
	const on = {enabled: true, maintenance: false};
	const off = {enabled: false, maintenance: false};
	const base = JSON.stringify({"a.one": on});

	it("keeps another admin's change to a different event", () => {
		expect(mergeNotices(base, {"a.one": on, "b.two": on}, {"c.three": on}))
			.toBe(JSON.stringify({"a.one": on, "b.two": on, "c.three": on}));
		expect(mergeNotices(base, {}, {"c.three": on})).toBe(JSON.stringify({"c.three": on}));
	});

	it("remembers that an event was turned off", () => {
		expect(mergeNotices(base, {"a.one": on}, {"a.one": off})).toBe(JSON.stringify({"a.one": off}));
	});

	it("stops when both changed the same event, even to the same choice", () => {
		expect(() => mergeNotices(base, {}, {"a.one": off})).toThrow(PLUGINS_CHANGED);
		expect(() => mergeNotices(base, {"a.one": {enabled: true, maintenance: true}}, {"a.one": off}))
			.toThrow(PLUGINS_CHANGED);
	});

	it("takes an unset base and stored value as all off, and refuses an unreadable stored value", () => {
		expect(mergeNotices(null, undefined, {"a.one": on})).toBe(base);
		expect(mergeNotices(base, {"a.one": on}, {})).toBe(base);
		expect(() => mergeNotices(null, "not JSON", {})).toThrow("Invalid plugin notification JSON");
	});
});

describe("controllerUpdate", () => {
	it("sends the paired routing bits of an edited pair along with the edit", () => {
		const reviewed = review({[AUTOSAVE.maintenanceField]: true}, {config: {[AUTOSAVE.bothField]: undefined}});
		expect(controllerUpdate(reviewed, {[AUTOSAVE.maintenanceField]: "true"})).toEqual({
			[AUTOSAVE.maintenanceField]: "true", [AUTOSAVE.bothField]: "false",
		});
	});

	it("sends the stored state of the bit that was not edited", () => {
		const reviewed = review({[HOST.maintenanceField]: false}, {
			config: {[HOST.maintenanceField]: true, [HOST.bothField]: true},
		});
		expect(controllerUpdate(reviewed, {[HOST.maintenanceField]: "false"})).toEqual({
			[HOST.maintenanceField]: "false", [HOST.bothField]: "true",
		});
	});

	it("adds nothing to an edited switch, nor the unedited half of joins and leaves", () => {
		expect(controllerUpdate(review({[AUTOSAVE.field]: true}), {[AUTOSAVE.field]: "true"}))
			.toEqual({[AUTOSAVE.field]: "true"});
		expect(Object.keys(controllerUpdate(review({[JOIN.bothField]: true}), {[JOIN.bothField]: "true"})))
			.toEqual([JOIN.bothField, JOIN.maintenanceField]);
	});

	it("replaces the full plugin choices with the changed events, even when there are none", () => {
		const reviewed = review({});
		const patch: Choices = {"a.one": {enabled: true, maintenance: false}};
		const fields = {[PLUGIN_NOTIFICATIONS]: "full"};
		expect(controllerUpdate(reviewed, fields, patch)).toEqual({[PLUGIN_NOTIFICATIONS]: patch});
		expect(controllerUpdate(reviewed, fields, {})).toEqual({[PLUGIN_NOTIFICATIONS]: {}});
	});
});

describe("reviewScopes", () => {
	const scopes = (...args: Parameters<typeof reviewScopes>) => Object.fromEntries(reviewScopes(...args));

	it("covers the enabled alerts that were edited", () => {
		expect(scopes(review({[HOST.field]: true}))).toEqual({host: false});
		expect(scopes(review({[AUTOSAVE.field]: true}))).toEqual({instance: false});
		expect(scopes(review({[HOST.field]: true, [AUTOSAVE.field]: true, [AUTOSAVE.maintenanceField]: true})))
			.toEqual({host: false, instance: true});
	});

	it("needs no channel for an alert that is off or was not edited", () => {
		expect(scopes(review({[AUTOSAVE.field]: false, [HOST.maintenanceField]: true}, {
			config: {[AUTOSAVE.field]: true, [JOIN.field]: true},
		}))).toEqual({});
	});

	it("covers the instances once the routing mode changes, because that moves plugin events", () => {
		expect(scopes(review({[SEPARATE_MAINTENANCE]: true}, {config: {[SEPARATE_MAINTENANCE]: false}})))
			.toEqual({instance: true});
		expect(scopes(review({[SEPARATE_MAINTENANCE]: false}, {config: {[SEPARATE_MAINTENANCE]: true}})))
			.toEqual({instance: false});
	});

	it("needs the maintenance channel once any alert of the scope uses it, in either order", () => {
		const both = {[JOIN.field]: true, [AUTOSAVE.field]: true};
		expect(scopes(review({...both, [JOIN.maintenanceField]: true}))).toEqual({instance: true});
		expect(scopes(review({...both, [AUTOSAVE.maintenanceField]: true}))).toEqual({instance: true});
	});

	it("ignores maintenance choices while there is no separate channel", () => {
		const reviewed = review({[HOST.field]: true, [HOST.maintenanceField]: true}, {
			config: {[SEPARATE_MAINTENANCE]: false},
		});
		expect(scopes(reviewed, {"a.one": {enabled: true, maintenance: true}})).toEqual({host: false, instance: false});
	});

	it("covers instances for a plugin notice that was turned on", () => {
		expect(scopes(review({}), {"a.one": {enabled: false, maintenance: true}})).toEqual({});
		expect(scopes(review({}), {
			"a.one": {enabled: true, maintenance: true}, "b.two": {enabled: true, maintenance: false},
		})).toEqual({instance: true});
	});
});

describe("verifyDefaultChannels", () => {
	const verify = (
		reviewed: ReturnType<typeof review>, changes: Config, scope: "host" | "instance", maintenance: boolean,
		hasInstances = false,
	) => () => verifyDefaultChannels(reviewed, latest(changes), new Map([[scope, maintenance]]), hasInstances);

	it.each(["host", "instance"] as const)("checks what the %s scope uses", (scope) => {
		const reviewed = review({});
		expect(verify(reviewed, {}, scope, true)).not.toThrow();
		expect(verify(reviewed, {[DEFAULT_CHANNEL]: OTHER}, scope, false)).toThrow(CHANNELS_CHANGED);
		expect(verify(reviewed, {[DEFAULT_MAINTENANCE]: OTHER}, scope, true)).toThrow(CHANNELS_CHANGED);
		expect(verify(reviewed, {[DEFAULT_MAINTENANCE]: OTHER}, scope, false)).not.toThrow();
	});

	it("checks the saved server only when maintenance has no regular channel to take it from", () => {
		const changes = {[DEFAULT_SERVER]: OTHER};
		const empty = {config: {[DEFAULT_CHANNEL]: null}};
		expect(verify(review({}), changes, "host", true)).not.toThrow();
		expect(verify(review({}, empty), {...changes, ...empty.config}, "host", true)).toThrow(CHANNELS_CHANGED);
		expect(verify(review({}, empty), {...changes, ...empty.config}, "host", false)).not.toThrow();
		// The channel is cleared by this same save.
		expect(verify(review({[DEFAULT_CHANNEL]: null}), changes, "host", true)).toThrow(CHANNELS_CHANGED);
	});

	it("leaves the defaults to each instance when there are any", () => {
		const changes = {[DEFAULT_CHANNEL]: OTHER, [DEFAULT_MAINTENANCE]: OTHER};
		expect(verify(review({}), changes, "instance", true, true)).not.toThrow();
		expect(verify(review({}), changes, "host", true, true)).toThrow(CHANNELS_CHANGED);
	});
});

describe("verifyInstanceChannels", () => {
	const verify = (own: Config, {now = own, changes = {}, maintenance = true, edits = {}}: {
		now?: Config; changes?: Config; maintenance?: boolean; edits?: Record<string, Value>;
	}) => () => verifyInstanceChannels(
		review({}, {instances: {4: own}, own: {4: edits}}), latest(changes), maintenance, 4, now,
	);
	const moved = {[DEFAULT_CHANNEL]: OTHER, [DEFAULT_MAINTENANCE]: OTHER, [DEFAULT_SERVER]: OTHER};

	it("stops when a channel of the instance changed", () => {
		expect(verify({}, {})).not.toThrow();
		expect(verify({}, {now: {[INSTANCE_CHANNEL]: OTHER}, maintenance: false})).toThrow(CHANNELS_CHANGED);
		expect(verify({}, {now: {[INSTANCE_MAINTENANCE]: OTHER}})).toThrow(CHANNELS_CHANGED);
		expect(verify({}, {now: {[INSTANCE_MAINTENANCE]: OTHER}, maintenance: false})).not.toThrow();
	});

	it("checks the defaults that an unset channel inherits", () => {
		expect(verify({}, {changes: {[DEFAULT_CHANNEL]: OTHER}, maintenance: false})).toThrow(CHANNELS_CHANGED);
		expect(verify({}, {changes: {[DEFAULT_MAINTENANCE]: OTHER}})).toThrow(CHANNELS_CHANGED);
		expect(verify({}, {changes: {[DEFAULT_MAINTENANCE]: OTHER}, maintenance: false})).not.toThrow();
	});

	it("checks the saved server when maintenance inherits an empty default channel", () => {
		const empty = {[DEFAULT_CHANNEL]: null};
		const reviewed = review({}, {config: empty, instances: {4: {}}});
		const now = latest({...empty, [DEFAULT_SERVER]: OTHER});
		expect(() => verifyInstanceChannels(reviewed, now, true, 4, {})).toThrow(CHANNELS_CHANGED);
		expect(() => verifyInstanceChannels(reviewed, now, false, 4, {})).not.toThrow();
	});

	it("needs no default for an instance with its own channels", () => {
		const regular = {[INSTANCE_CHANNEL]: REGULAR};
		expect(verify({...regular, [INSTANCE_MAINTENANCE]: OPERATIONS}, {changes: moved})).not.toThrow();
		expect(verify(regular, {changes: {[DEFAULT_CHANNEL]: OTHER}})).not.toThrow();
		expect(verify(regular, {changes: {[DEFAULT_MAINTENANCE]: OTHER}})).toThrow(CHANNELS_CHANGED);
	});

	it("needs nothing else for an instance that is off", () => {
		const off = {[INSTANCE_CHANNEL]: "off"};
		expect(verify(off, {changes: moved, now: {...off, [INSTANCE_MAINTENANCE]: OTHER}})).not.toThrow();
		expect(verify(off, {now: {}})).toThrow(CHANNELS_CHANGED);
	});

	it("follows the channel this save gives the instance, and compares the stored one", () => {
		const own = {[INSTANCE_CHANNEL]: REGULAR, [INSTANCE_MAINTENANCE]: OPERATIONS};
		expect(verify(own, {edits: {[INSTANCE_CHANNEL]: null}, changes: {[DEFAULT_CHANNEL]: OTHER}}))
			.toThrow(CHANNELS_CHANGED);
		expect(verify(own, {edits: {[INSTANCE_CHANNEL]: "off"}, changes: moved})).not.toThrow();
		expect(verify(own, {edits: {[INSTANCE_MAINTENANCE]: null}, changes: {[DEFAULT_MAINTENANCE]: OTHER}}))
			.toThrow(CHANNELS_CHANGED);
		expect(verify(own, {edits: {[INSTANCE_CHANNEL]: OTHER}, now: {...own, [INSTANCE_CHANNEL]: OTHER}}))
			.toThrow(CHANNELS_CHANGED);
	});
});
