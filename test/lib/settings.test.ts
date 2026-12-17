import {describe, expect, it} from "vitest";

import {DEFAULT_TEMPLATE, MAINTENANCE_FIELDS, NOTICES, plugin} from "../../index.js";
import {
	AUTOSAVE_NOTICES, JOIN_NOTICES, KICK_NOTICES, LEAVE_NOTICES,
	DEFAULT_MAINTENANCE, INSTANCE_MAINTENANCE, SEPARATE_MAINTENANCE,
	DEFAULT_CHANNEL, INSTANCE_CHANNEL, INSTANCE_NOTICES, TEMPLATE, TOKEN, keyOf, valueOf, valuesOf, wireOf, withEdit,
	withoutStored, type Edit,
} from "../../lib/settings.js";

const edit = (field: string, value: Edit["value"], owner: Edit["owner"] = null): Edit => ({owner, field, value});

describe("notification compatibility", () => {
	it.each([
		["INSTANCE", "instance_status", true, true],
		["HOST", "host_connections", true, true],
		["AUTOSAVE", "autosaves", false, true],
		["JOIN", "player_joins", true, false],
		["LEAVE", "player_leaves", true, false],
		["KICK", "player_kicks", true, false],
		["DEATH", "player_deaths", true, false],
		["ACHIEVEMENT", "achievements", true, false],
		["ROCKET", "rocket_launched", true, false],
		["RESEARCH", "research_finished", true, false],
	] as const)("keeps the stored keys and defaults for %s", (kind, suffix, enabled, maintenance) => {
		const {field, maintenanceField} = NOTICES[kind];
		expect(field).toBe(`chat_relay.notify_${suffix}`);
		expect(maintenanceField).toBe(`chat_relay.maintenance_${suffix}`);
		for (const [key, initialValue] of [[field, enabled], [maintenanceField, maintenance]] as const) {
			expect(plugin.controllerConfigFields?.[key]).toMatchObject({initialValue, type: "boolean", hidden: true});
		}
	});
});

describe("valueOf", () => {
	it("holds a text and a switch as they are", () => {
		expect(valueOf("123")).toBe("123");
		expect(valueOf(false)).toBe(false);
	});

	it.each(["", null, undefined, 7])("holds %j as a setting that is not set", (raw) => {
		expect(valueOf(raw)).toBeNull();
	});
});

describe("valuesOf", () => {
	it("defaults to quiet autosaves and keeps the player notices on", () => {
		for (const field of [AUTOSAVE_NOTICES, JOIN_NOTICES, LEAVE_NOTICES, KICK_NOTICES] as const) {
			const initial = field !== AUTOSAVE_NOTICES;
			expect(plugin.controllerConfigFields?.[field]?.initialValue).toBe(initial);
			expect(new Map(valuesOf(null, {[field]: initial})).get(keyOf(null, field))).toBe(initial);
			expect(wireOf(edit(field, !initial))).toBe(String(!initial));
		}
	});

	it("shows a legacy off default as empty and preserves an instance opt-out", () => {
		expect(new Map(valuesOf(null, {[DEFAULT_CHANNEL]: "Off"})).get(keyOf(null, DEFAULT_CHANNEL))).toBeNull();
		expect(new Map(valuesOf(4, {[INSTANCE_CHANNEL]: "off"})).get(keyOf(4, INSTANCE_CHANNEL))).toBe("off");
	});

	it("keeps routing opt-in and stores the default and instance destinations independently", () => {
		for (const field of [SEPARATE_MAINTENANCE, ...Object.values(MAINTENANCE_FIELDS)] as const) {
			const defaults: readonly string[] = [
				MAINTENANCE_FIELDS.INSTANCE, MAINTENANCE_FIELDS.HOST,
				MAINTENANCE_FIELDS.AUTOSAVE,
			];
			expect(plugin.controllerConfigFields?.[field]?.initialValue).toBe(defaults.includes(field));
			expect(new Map(valuesOf(null, {[field]: true})).get(keyOf(null, field))).toBe(true);
		}
		const defaults = new Map(valuesOf(null, {[DEFAULT_MAINTENANCE]: "123"}));
		expect(defaults.get(keyOf(null, DEFAULT_MAINTENANCE))).toBe("123");
		expect(defaults.has(keyOf(null, INSTANCE_MAINTENANCE))).toBe(false);
	});

	it("reads the fields of an instance from its config", () => {
		const config = {[INSTANCE_CHANNEL]: "123", [INSTANCE_MAINTENANCE]: "456", "instance.name": "Nauvis"};
		expect(valuesOf(4, config)).toEqual([
			[keyOf(4, INSTANCE_CHANNEL), "123"],
			[keyOf(4, INSTANCE_MAINTENANCE), "456"],
		]);
	});

	it("reads the fields of the controller, and never the token", () => {
		const values = new Map(valuesOf(null, {[DEFAULT_CHANNEL]: "123", [TOKEN]: "secret", [INSTANCE_NOTICES]: true}));

		expect(values.get(keyOf(null, DEFAULT_CHANNEL))).toBe("123");
		expect(values.get(keyOf(null, INSTANCE_NOTICES))).toBe(true);
		expect(values.has(keyOf(null, TOKEN))).toBe(false);
	});

	it("reads every field as not set from a config that is no config", () => {
		expect(valuesOf(4, null)).toEqual([[keyOf(4, INSTANCE_CHANNEL), null], [keyOf(4, INSTANCE_MAINTENANCE), null]]);
	});
});

describe("wireOf", () => {
	it("sends a switch as text, and a setting that is not set as an empty text", () => {
		expect(wireOf(edit(INSTANCE_NOTICES, false))).toBe("false");
		expect(wireOf(edit(DEFAULT_CHANNEL, null))).toBe("");
		expect(wireOf(edit(DEFAULT_CHANNEL, "123"))).toBe("123");
	});

	it("sends the default template for one that was emptied", () => {
		expect(wireOf(edit(TEMPLATE, null))).toBe(DEFAULT_TEMPLATE);
	});
});

describe("withEdit", () => {
	it("stages an explicit empty token for removal and cancels it with null", () => {
		const edits = withEdit(new Map(), null, edit(TOKEN, ""));
		expect(wireOf(edits.get(keyOf(null, TOKEN))!)).toBe("");
		expect(withEdit(edits, null, edit(TOKEN, null)).size).toBe(0);
	});

	it("holds a value that differs from the stored one", () => {
		const edits = withEdit(new Map(), "123", edit(DEFAULT_CHANNEL, "456"));

		expect([...edits.values()]).toEqual([edit(DEFAULT_CHANNEL, "456")]);
	});

	it("holds no edit for a value that is the stored one again", () => {
		const typed = withEdit(new Map(), "123", edit(DEFAULT_CHANNEL, "456"));

		expect(withEdit(typed, "123", edit(DEFAULT_CHANNEL, "123")).size).toBe(0);
	});

	it("keeps the edits of other fields and other owners", () => {
		let edits = withEdit(new Map(), null, edit(INSTANCE_CHANNEL, "1", 4));
		edits = withEdit(edits, null, edit(INSTANCE_CHANNEL, "2", 5));
		edits = withEdit(edits, null, edit(DEFAULT_CHANNEL, "3"));

		expect(edits.size).toBe(3);
		expect(edits.get(keyOf(4, INSTANCE_CHANNEL))?.value).toBe("1");
	});

	it("leaves the edits it was given as they were", () => {
		const before = new Map();
		withEdit(before, null, edit(DEFAULT_CHANNEL, "3"));

		expect(before.size).toBe(0);
	});
});

describe("withoutStored", () => {
	it("drops the edits that were stored", () => {
		const stored = new Map([[keyOf(null, DEFAULT_CHANNEL), edit(DEFAULT_CHANNEL, "3")]]);
		const edits = new Map([...stored, [keyOf(4, INSTANCE_CHANNEL), edit(INSTANCE_CHANNEL, "1", 4)]]);

		expect([...withoutStored(edits, stored).keys()]).toEqual([keyOf(4, INSTANCE_CHANNEL)]);
	});

	it("keeps an edit that was changed again while it was being stored", () => {
		const stored = new Map([[keyOf(null, DEFAULT_CHANNEL), edit(DEFAULT_CHANNEL, "3")]]);
		const edits = new Map([[keyOf(null, DEFAULT_CHANNEL), edit(DEFAULT_CHANNEL, "34")]]);

		expect(withoutStored(edits, stored).size).toBe(1);
	});
});
