import {describe, expect, it} from "vitest";

import {NOTICES} from "../../index.js";
import {PLUGIN_NOTIFICATIONS, type Choices} from "../../lib/pluginSettings.js";
import {PLUGIN_TEMPLATES} from "../../lib/pluginTemplates.js";
import {
	CONTROLLER_FIELDS, DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, DEFAULT_SERVER, DETECT_TRANSFERS, GAME_PREFIX, INVITE,
	INSTANCE_CHANNEL, INSTANCE_MAINTENANCE, PING_COORDINATES, PING_MAPS, SEPARATE_MAINTENANCE, TEMPLATE,
	NOTICE_FIELDS, TO_DISCORD, TO_GAME,
	keyOf, valuesOf, withEdit, type Edit, type Owner, type Value,
} from "../../lib/settings.js";
import {
	affectedFields, controllerUpdate, mergeNotices, rebaseDraft, rebaseEdits, reviewedChannels, reviewedSettings,
	reviewScopes, verifyReviewed,
} from "../../lib/settingsSave.js";

type Config = Record<string, unknown>;

const {HOST, AUTOSAVE, JOIN, LEAVE} = NOTICES;
const REGULAR = "100000000000000010";
const OPERATIONS = "100000000000000020";
const OTHER = "100000000000000030";
const SOLAR = "100000000000000001";

const changed = (...names: string[]) => `Changed since your review: ${names.join(", ")}.`;
const refusal = (...names: string[]) => `${changed(...names)} Your edits are kept. Review them again.`;
const PLUGINS_CHANGED = "Plugin notifications changed: a.one. Review any remaining edits.";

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
	return reviewedSettings({saved, edits, base: saved});
}
const verifying = (
	reviewed: ReturnType<typeof review>, now: ReturnType<typeof latest>, settings = reviewed.pending,
) => () => verifyReviewed(reviewed, settings, now, owner => (owner === null ? "Default" : "Nauvis"));

it("leaves plugin events and templates out of the comparison, because each event is merged on its own", () => {
	const event = JSON.stringify({"a.one": {enabled: true, maintenance: false}});
	const template = JSON.stringify({"a.one": {text: "Done", layout: true}});
	expect(review({[PLUGIN_NOTIFICATIONS]: event, [PLUGIN_TEMPLATES]: template}).pending).toEqual(
		[SEPARATE_MAINTENANCE, TEMPLATE].map(field => ({owner: null, field})),
	);
});

describe("affectedFields", () => {
	it("reviews both chat directions, and joins with leaves, as one choice", () => {
		expect(affectedFields(null, field => field === TO_GAME)).toEqual([TO_DISCORD, TO_GAME]);
		expect(affectedFields(null, field => field === LEAVE.bothField)).toEqual([
			SEPARATE_MAINTENANCE,
			JOIN.field, JOIN.maintenanceField, JOIN.bothField, LEAVE.field, LEAVE.maintenanceField, LEAVE.bothField,
		]);
		expect(affectedFields(null, field => field === AUTOSAVE.field)).toEqual([
			SEPARATE_MAINTENANCE, AUTOSAVE.field, AUTOSAVE.maintenanceField, AUTOSAVE.bothField,
		]);
	});

	it("reviews every other setting on its own, and a template with the shared layout", () => {
		const alone = [DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, DEFAULT_SERVER, DETECT_TRANSFERS, GAME_PREFIX, INVITE];
		for (const setting of alone) { expect(affectedFields(null, field => field === setting)).toEqual([setting]); }
		expect(affectedFields(null, field => field === JOIN.templateField)).toEqual([TEMPLATE, JOIN.templateField]);
	});

	it("reviews plugin events with the maintenance switch or the shared layout that they rely on", () => {
		expect(affectedFields(null, field => field === SEPARATE_MAINTENANCE))
			.toEqual([SEPARATE_MAINTENANCE, PLUGIN_NOTIFICATIONS, ...NOTICE_FIELDS]);
		expect(affectedFields(null, field => field === PLUGIN_NOTIFICATIONS))
			.toEqual([SEPARATE_MAINTENANCE, PLUGIN_NOTIFICATIONS]);
		expect(affectedFields(null, field => field === PLUGIN_TEMPLATES)).toEqual([TEMPLATE, PLUGIN_TEMPLATES]);
	});

	it("reviews each channel of an instance on its own", () => {
		expect(affectedFields(4, field => field === INSTANCE_CHANNEL)).toEqual([INSTANCE_CHANNEL]);
	});

	it("covers every setting of the page, and never the token", () => {
		expect(new Set(affectedFields(null, () => true))).toEqual(new Set(CONTROLLER_FIELDS));
	});
});

describe("reviewedSettings", () => {
	const plugins = (enabled: boolean) => JSON.stringify(enabled ? {"a.b": {enabled, maintenance: false}} : {});
	const reread = new Map(valuesOf(null, {
		...stored, [SEPARATE_MAINTENANCE]: false, [AUTOSAVE.field]: true, [PLUGIN_NOTIFICATIONS]: plugins(true),
		[DEFAULT_CHANNEL]: OTHER,
	}));
	const base = new Map(valuesOf(null, {...stored, [PLUGIN_NOTIFICATIONS]: plugins(false)}));
	const state = (...edits: Edit[]) => reviewedSettings({
		base, saved: reread, edits: new Map(edits.map(edit => [keyOf(edit.owner, edit.field), edit])),
	});

	it("keeps the values the edits were made on when the configs are read again", () => {
		const {savedOf, get} = state(
			{owner: null, field: AUTOSAVE.maintenanceField, value: true},
			{owner: null, field: PLUGIN_NOTIFICATIONS, value: "{}"},
		);
		expect(savedOf(null, SEPARATE_MAINTENANCE)).toBe(true);
		expect(savedOf(null, AUTOSAVE.field)).toBe(false);
		expect(savedOf(null, AUTOSAVE.bothField)).toBe(false);
		expect(savedOf(null, PLUGIN_NOTIFICATIONS)).toBe(plugins(false));
		expect(savedOf(null, DEFAULT_CHANNEL)).toBe(OTHER);
		expect(get(null, AUTOSAVE.maintenanceField)).toBe(true);
	});

	it("shows what was read last without a routing edit", () => {
		const {savedOf, get, pending} = state({owner: null, field: DEFAULT_CHANNEL, value: null});
		expect(pending).toEqual([{owner: null, field: DEFAULT_CHANNEL}]);
		expect(savedOf(null, DEFAULT_CHANNEL)).toBe(REGULAR);
		expect(savedOf(null, SEPARATE_MAINTENANCE)).toBe(false);
		expect(savedOf(null, AUTOSAVE.field)).toBe(true);
		expect(savedOf(null, PLUGIN_NOTIFICATIONS)).toBe(plugins(true));
		expect(get(null, DEFAULT_CHANNEL)).toBeNull();
	});

	it("holds nothing before the first read", () => {
		const {get, savedOf} = reviewedSettings({base, saved: null, edits: new Map()});
		expect([get(null, DEFAULT_CHANNEL), savedOf(4, INSTANCE_CHANNEL)]).toEqual([null, null]);
	});
});

describe("verifyReviewed", () => {
	it("checks Coordinates and Map together before saving either preference", () => {
		const config = {[PING_COORDINATES]: "off", [PING_MAPS]: false};
		const coordinates = review({[PING_COORDINATES]: "coordinates"}, {config});
		expect(verifying(coordinates, latest(config))).not.toThrow();
		expect(verifying(coordinates, latest({...config, [PING_MAPS]: true}))).toThrow(refusal("Ping maps"));
		const maps = review({[PING_MAPS]: false});
		expect(verifying(maps, latest({[PING_COORDINATES]: "off"}))).toThrow(refusal("Ping coordinates"));
	});

	const edited = review({[AUTOSAVE.field]: true});

	it("passes while the stored values are the reviewed ones", () => {
		expect(verifying(edited, latest())).not.toThrow();
	});

	it.each([AUTOSAVE.maintenanceField, AUTOSAVE.bothField])(
		"stops when another admin changed %s of the edited choice", (field) => {
			expect(verifying(edited, latest({[field]: true}))).toThrow(refusal("Autosaves · Destination"));
		},
	);

	it("stops when the other chat direction or the paired notice changed", () => {
		const chat = review({[TO_GAME]: false});
		const joins = review({[JOIN.field]: true});
		expect(verifying(chat, latest({[TO_DISCORD]: false}))).toThrow(refusal("Factorio to Discord"));
		expect(verifying(joins, latest({[LEAVE.field]: true}))).toThrow(refusal("Player leaves"));
	});

	it("allows a concurrent change to another setting", () => {
		expect(verifying(edited, latest({
			[HOST.field]: true, [TO_GAME]: false, [GAME_PREFIX]: "[X]", [DEFAULT_CHANNEL]: OTHER,
		}))).not.toThrow();
	});

	it("names everything that changed once, and the routing mode only when routing was edited", () => {
		const changes = {
			[SEPARATE_MAINTENANCE]: false, [TO_GAME]: false,
			[AUTOSAVE.maintenanceField]: true, [AUTOSAVE.bothField]: true,
		};
		const chat = review({[TO_DISCORD]: false});
		expect(verifying(edited, latest(changes)))
			.toThrow(refusal("Separate maintenance channel", "Autosaves · Destination"));
		expect(verifying(chat, latest({[SEPARATE_MAINTENANCE]: false}))).not.toThrow();
		expect(verifying(review({[DEFAULT_CHANNEL]: OTHER}), latest(changes))).not.toThrow();
	});

	it("stops when the edited channel of an instance changed, and leaves its other channel out", () => {
		const reviewed = review({}, {instances: {4: {}}, own: {4: {[INSTANCE_CHANNEL]: REGULAR}}});
		const now = (own: Config) => new Map(valuesOf(4, own));
		expect(verifying(reviewed, now({[INSTANCE_CHANNEL]: OTHER}))).toThrow(refusal("Nauvis · Chat channel"));
		expect(verifying(reviewed, now({[INSTANCE_MAINTENANCE]: OTHER}))).not.toThrow();
	});
});

describe("rebaseEdits", () => {
	const draft = (fields: Record<string, Value>, theirs: Config, config: Config = {}) => {
		const reviewed = review(fields, {config});
		const edits = rebaseEdits(reviewed.edits, reviewed, latest({...config, ...theirs}));
		return Object.fromEntries([...edits.values()].map(({field, value}) => [field, value]));
	};

	it.each<[string, Record<string, Value>, Config, Config, Record<string, Value>]>([
		["both chat directions", {[TO_GAME]: false}, {[TO_DISCORD]: false}, {},
			{[TO_GAME]: false, [TO_DISCORD]: true}],
		["where an alert goes", {[AUTOSAVE.maintenanceField]: true},
			{[AUTOSAVE.maintenanceField]: true, [AUTOSAVE.bothField]: true}, {[AUTOSAVE.field]: true},
			{[AUTOSAVE.bothField]: false}],
		["joins with leaves", {[JOIN.field]: false}, {[LEAVE.field]: false}, {[JOIN.field]: true, [LEAVE.field]: true},
			{[JOIN.field]: false, [LEAVE.field]: true}],
		["joins without their destination, once only leaves are on", {[JOIN.field]: false},
			{[JOIN.maintenanceField]: true, [LEAVE.maintenanceField]: true}, {[JOIN.field]: true, [LEAVE.field]: true},
			{[JOIN.field]: false, [LEAVE.maintenanceField]: false}],
		["an alert without its destination, once it is off", {[AUTOSAVE.field]: false},
			{[AUTOSAVE.maintenanceField]: true}, {[AUTOSAVE.field]: true}, {[AUTOSAVE.field]: false}],
		["an alert without the destination that a single channel hides", {[AUTOSAVE.field]: true},
			{[SEPARATE_MAINTENANCE]: true, [AUTOSAVE.field]: true, [AUTOSAVE.maintenanceField]: false},
			{[SEPARATE_MAINTENANCE]: false, [AUTOSAVE.maintenanceField]: true}, {}],
	])("keeps what the review showed for %s", (_, fields, theirs, config, expected) => {
		expect(draft(fields, theirs, config)).toEqual(expected);
	});

	it("rebases a mode change and an event edit on the newly reviewed plugin routes", () => {
		const own = {"other.notice": {enabled: true, maintenance: false}};
		const reviewed = review({[SEPARATE_MAINTENANCE]: false, [PLUGIN_NOTIFICATIONS]: JSON.stringify(own)});
		const theirs = {"guard.griefing": {enabled: true, maintenance: true}};
		const saved = latest({[PLUGIN_NOTIFICATIONS]: theirs});
		expect(verifying(reviewed, saved)).toThrow("Plugin notifications");
		const next = reviewedSettings({...rebaseDraft(reviewed, saved), saved});
		expect(next.get(null, SEPARATE_MAINTENANCE)).toBe(false);
		expect(next.savedOf(null, PLUGIN_NOTIFICATIONS)).toBe(JSON.stringify(theirs));
		expect(JSON.parse(String(next.get(null, PLUGIN_NOTIFICATIONS)))).toEqual({...theirs, ...own});
		expect(verifying(next, saved)).not.toThrow();
	});

	it("keeps only the ping setting that was edited, because Coordinates and Map are two controls", () => {
		const config = {[PING_COORDINATES]: "off", [PING_MAPS]: true};
		expect(draft({[PING_COORDINATES]: "coordinates"}, {[PING_MAPS]: false}, config))
			.toEqual({[PING_COORDINATES]: "coordinates"});
		expect(draft({[PING_MAPS]: false}, {[PING_COORDINATES]: "coordinates"}, config)).toEqual({[PING_MAPS]: false});
	});

	it("keeps an edit without turning back the shared layout or the maintenance switch it was reviewed with", () => {
		expect(draft({[JOIN.templateField]: "{user}"}, {[TEMPLATE]: "Theirs {content}"}))
			.toEqual({[JOIN.templateField]: "{user}"});
		expect(draft({[AUTOSAVE.field]: true}, {[SEPARATE_MAINTENANCE]: false})).toEqual({[AUTOSAVE.field]: true});
	});

	it("leaves nothing to save when another admin stored the same, and the refusal says so", () => {
		expect(draft({[TO_GAME]: false}, {[TO_GAME]: false})).toEqual({});
		expect(verifying(review({[TO_GAME]: false}), latest({[TO_GAME]: false})))
			.toThrow("Changed since your review: Discord to Factorio. Nothing is left to save.");
	});
});

describe("a fresh review after a refusal", () => {
	const wording = (override: string) => ({schema: "", override});
	const on = {enabled: true, maintenance: false};
	const off = {enabled: false, maintenance: false};

	it("keeps just our template edits and removals over the other admin's templates", () => {
		const base = latest({[PLUGIN_TEMPLATES]: JSON.stringify({
			"a.one": wording("Before"), "a.remove": wording("Remove"),
		})});
		const key = keyOf(null, PLUGIN_TEMPLATES);
		const value = JSON.stringify({"a.one": wording("Mine")});
		const edits = new Map([[key, {owner: null, field: PLUGIN_TEMPLATES, value}]]);
		const newer = JSON.stringify({
			"a.one": wording("Theirs"), "a.remove": wording("Remove"), "b.two": wording("Added"),
		});
		const saved = latest({[PLUGIN_TEMPLATES]: newer});
		const revised = rebaseDraft(reviewedSettings({base, edits, saved: base}), saved);
		const next = reviewedSettings({...revised, saved});
		expect(next.savedOf(null, PLUGIN_TEMPLATES)).toBe(newer);
		expect(JSON.parse(String(next.get(null, PLUGIN_TEMPLATES)))).toEqual({
			"a.one": wording("Mine"), "b.two": wording("Added"),
		});
	});

	const mine = {"a.one": wording("Mine")};
	it.each([
		["spacing", JSON.stringify(mine), JSON.stringify(mine, null, 2)],
		["key order", JSON.stringify(mine), JSON.stringify({"a.one": {override: "Mine", schema: ""}})],
		["empty object", null, "{}"],
	])("drops an equivalent template edit when stored JSON differs by %s", (_, value, current) => {
		const base = latest({[PLUGIN_TEMPLATES]: JSON.stringify({"a.one": wording("Before")})});
		const key = keyOf(null, PLUGIN_TEMPLATES);
		const edits = new Map([[key, {owner: null, field: PLUGIN_TEMPLATES, value}]]);
		const saved = latest({[PLUGIN_TEMPLATES]: current});
		const revised = rebaseDraft(reviewedSettings({base, edits, saved: base}), saved);
		expect(revised.edits.size).toBe(0);
		expect(revised.base.get(key)).toBe(current);
	});

	it("counts merged event edits when another admin already saved the same prefix and event", () => {
		const fields = {[GAME_PREFIX]: "[Same]", [PLUGIN_NOTIFICATIONS]: JSON.stringify({"a.one": on})};
		expect(verifying(review(fields), latest(fields)))
			.toThrow("Changed since your review: In-game prefix. Nothing is left to save.");
	});

	it("drops an event already saved the same way, without turning another admin's event off", () => {
		const base = latest({[PLUGIN_NOTIFICATIONS]: {"a.one": on}});
		const key = keyOf(null, PLUGIN_NOTIFICATIONS);
		const value = JSON.stringify({"a.one": off});
		const edits = new Map([[key, {owner: null, field: PLUGIN_NOTIFICATIONS, value}]]);
		const saved = latest({[PLUGIN_NOTIFICATIONS]: {"a.one": off, "b.two": on}});
		const revised = rebaseDraft(reviewedSettings({base, edits, saved: base}), saved);
		expect(revised.edits.size).toBe(0);
		expect(revised.base.get(key)).toBe(saved.get(key));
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

	it("rechecks a host route that a mode switch redirects to regular chat", () => {
		expect(scopes(review({[SEPARATE_MAINTENANCE]: false}, {
			config: {[HOST.field]: true, [HOST.maintenanceField]: true},
		}))).toEqual({host: false, instance: false});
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

describe("reviewedChannels of the defaults", () => {
	const verify = (
		reviewed: ReturnType<typeof review>, changes: Config, scope: "host" | "instance", maintenance: boolean,
		instanceIds: number[] = [],
	) => verifying(reviewed, new Map([...latest(changes), ...valuesOf(4, {})]),
		reviewedChannels(reviewed, new Map([[scope, maintenance]]), instanceIds));
	const chat = changed("Default · Chat channel");
	const maintenanceChannel = changed("Default · Maintenance channel");
	const server = changed("Default Discord server");

	it.each(["host", "instance"] as const)("checks what the %s scope uses", (scope) => {
		const reviewed = review({});
		expect(verify(reviewed, {}, scope, true)).not.toThrow();
		expect(verify(reviewed, {[DEFAULT_CHANNEL]: OTHER}, scope, false)).toThrow(chat);
		expect(verify(reviewed, {[DEFAULT_MAINTENANCE]: OTHER}, scope, true)).toThrow(maintenanceChannel);
		expect(verify(reviewed, {[DEFAULT_MAINTENANCE]: OTHER}, scope, false)).not.toThrow();
	});

	it("checks the saved server only when maintenance has no regular channel to take it from", () => {
		const changes = {[DEFAULT_SERVER]: OTHER};
		const empty = {config: {[DEFAULT_CHANNEL]: null}};
		expect(verify(review({}), changes, "host", true)).not.toThrow();
		expect(verify(review({}, empty), {...changes, ...empty.config}, "host", true)).toThrow(server);
		expect(verify(review({}, empty), {...changes, ...empty.config}, "host", false)).not.toThrow();
		// The channel is cleared by this same save.
		expect(verify(review({[DEFAULT_CHANNEL]: null}), changes, "host", true)).toThrow(server);
	});

	it("names both defaults for a host notice, also when there are instances", () => {
		const changes = {[DEFAULT_CHANNEL]: OTHER, [DEFAULT_MAINTENANCE]: OTHER};
		expect(verify(review({}), changes, "host", true, [4]))
			.toThrow(changed("Default · Chat channel", "Default · Maintenance channel"));
	});
});

describe("reviewedChannels of an instance", () => {
	const verify = (own: Config, {now = own, changes = {}, maintenance = true, edits = {}}: {
		now?: Config; changes?: Config; maintenance?: boolean; edits?: Record<string, Value>;
	}) => {
		const reviewed = review({}, {instances: {4: own}, own: {4: edits}});
		return verifying(reviewed, new Map([...latest(changes), ...valuesOf(4, now)]),
			reviewedChannels(reviewed, new Map([["instance", maintenance]]), [4]));
	};
	const chat = changed("Nauvis · Chat channel");
	const maintenanceChannel = changed("Nauvis · Maintenance channel");
	const defaultChat = changed("Default · Chat channel");
	const defaultMaintenance = changed("Default · Maintenance channel");
	const moved = {[DEFAULT_CHANNEL]: OTHER, [DEFAULT_MAINTENANCE]: OTHER, [DEFAULT_SERVER]: OTHER};

	it("stops when a channel of the instance changed", () => {
		expect(verify({}, {})).not.toThrow();
		expect(verify({}, {now: {[INSTANCE_CHANNEL]: OTHER}, maintenance: false})).toThrow(chat);
		expect(verify({}, {now: {[INSTANCE_MAINTENANCE]: OTHER}})).toThrow(maintenanceChannel);
		expect(verify({}, {now: {[INSTANCE_MAINTENANCE]: OTHER}, maintenance: false})).not.toThrow();
	});

	it("checks the defaults that an unset channel inherits", () => {
		expect(verify({}, {changes: {[DEFAULT_CHANNEL]: OTHER}, maintenance: false})).toThrow(defaultChat);
		expect(verify({}, {changes: {[DEFAULT_MAINTENANCE]: OTHER}})).toThrow(defaultMaintenance);
		expect(verify({}, {changes: {[DEFAULT_MAINTENANCE]: OTHER}, maintenance: false})).not.toThrow();
	});

	it("checks the saved server when maintenance inherits an empty default channel", () => {
		const empty = {[DEFAULT_CHANNEL]: null};
		const reviewed = review({}, {config: empty, instances: {4: {}}});
		const now = new Map([...latest({...empty, [DEFAULT_SERVER]: OTHER}), ...valuesOf(4, {})]);
		const channels = (maintenance: boolean) => (
			reviewedChannels(reviewed, new Map([["instance", maintenance]]), [4])
		);
		expect(verifying(reviewed, now, channels(true))).toThrow(changed("Default Discord server"));
		expect(verifying(reviewed, now, channels(false))).not.toThrow();
	});

	it("needs no default for an instance with its own channels", () => {
		const regular = {[INSTANCE_CHANNEL]: REGULAR};
		expect(verify({...regular, [INSTANCE_MAINTENANCE]: OPERATIONS}, {changes: moved})).not.toThrow();
		expect(verify(regular, {changes: {[DEFAULT_CHANNEL]: OTHER}})).not.toThrow();
		expect(verify(regular, {changes: {[DEFAULT_MAINTENANCE]: OTHER}})).toThrow(defaultMaintenance);
	});

	it("needs nothing else for an instance that is off", () => {
		const off = {[INSTANCE_CHANNEL]: "off"};
		expect(verify(off, {changes: moved, now: {...off, [INSTANCE_MAINTENANCE]: OTHER}})).not.toThrow();
		expect(verify(off, {now: {}})).toThrow(chat);
	});

	it("follows the channel this save gives the instance, and compares the stored one", () => {
		const own = {[INSTANCE_CHANNEL]: REGULAR, [INSTANCE_MAINTENANCE]: OPERATIONS};
		expect(verify(own, {edits: {[INSTANCE_CHANNEL]: null}, changes: {[DEFAULT_CHANNEL]: OTHER}}))
			.toThrow(defaultChat);
		expect(verify(own, {edits: {[INSTANCE_CHANNEL]: "off"}, changes: moved})).not.toThrow();
		expect(verify(own, {edits: {[INSTANCE_MAINTENANCE]: null}, changes: {[DEFAULT_MAINTENANCE]: OTHER}}))
			.toThrow(defaultMaintenance);
		expect(verify(own, {edits: {[INSTANCE_CHANNEL]: OTHER}, now: {...own, [INSTANCE_CHANNEL]: OTHER}}))
			.toThrow(chat);
	});
});
