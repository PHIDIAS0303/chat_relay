import {ValidationError, type ControllerConfigFields} from "@clusterio/lib";
import {describe, expect, test as base, vi} from "vitest";
import {DiscordBot} from "../discord/index.js";
import {DEFAULT_TEMPLATE, NOTICES} from "../index.js";
import {ControllerSettingsSaveRequest} from "../lib/settingsMessages.js";
import {MAX_PLUGIN_NOTICES, PLUGIN_NOTIFICATIONS} from "../lib/pluginSettings.js";
import {PLUGIN_TEMPLATES} from "../lib/pluginTemplates.js";
import {controllerSettingsRequest} from "../lib/settingsSave.js";
import {
	DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, DEFAULT_SERVER, DETECT_TRANSFERS, GAME_PREFIX, INVITE, PING_COORDINATES,
	SEPARATE_MAINTENANCE, TEMPLATE, TO_DISCORD, TOKEN, keyOf, valuesOf,
} from "../lib/settings.js";
import {startController} from "./controller.js";

const OURS = "100000000000000010";
const THEIRS = "100000000000000020";
const AUTOSAVES = NOTICES.AUTOSAVE.field;
const on = {enabled: true, maintenance: false};

const test = base.extend("cluster", async ({}, {onCleanup}) => {
	const cluster = await startController();
	onCleanup(() => cluster.hooks.shutdown.invoke());
	const config = cluster.controller.config;
	/** The page of one admin: it reads the settings now, and saves later. */
	const openPage = () => {
		const read = new Map(valuesOf(null, config.toRemote("control")));
		return (fields: ControllerSettingsSaveRequest["fields"]) => (
			cluster.call(controllerSettingsRequest(fields, (owner, field) => read.get(keyOf(owner, field)) ?? null)!)
		);
	};
	return {...cluster, openPage, stored: (field: string) => config.get(field as keyof ControllerConfigFields)};
});

describe("When two admins have the page open", () => {
	test.for([
		[GAME_PREFIX, "[Theirs]", "[Ours]", "In-game prefix"],
		[INVITE, "theirs", "ours", "Player invite"],
		[DEFAULT_SERVER, THEIRS, OURS, "Default Discord server"],
		[DEFAULT_CHANNEL, THEIRS, OURS, "Default · Chat channel"],
		[DEFAULT_MAINTENANCE, THEIRS, OURS, "Default · Maintenance channel"],
		[TO_DISCORD, "false", "false", "Factorio to Discord"],
		[PING_COORDINATES, "off", "map-preview", "Ping coordinates"],
		[DETECT_TRANSFERS, "false", "false", "Detect transfers and reconnects"],
		[TEMPLATE, "Theirs {content}", "Ours {content}", "Message template"],
	])("the second save of %s is refused by its name on the page", async (
		[field, theirs, ours, name], {cluster: {openPage, stored}},
	) => {
		const [first, second] = [openPage(), openPage()];
		await first({[field]: theirs});
		const [kept, alert] = [stored(field), stored(AUTOSAVES)];
		await expect(second({[field]: ours, [AUTOSAVES]: String(!alert)})).rejects.toThrow(
			`Changed since your review: ${name}. Review any remaining edits.`,
		);
		expect(stored(field)).toBe(kept);
		expect(stored(AUTOSAVES)).toBe(alert);
	});

	test.for([false, true])("changing channel mode rechecks all plugin routes (with patch %s)", async (
		withPatch, {cluster: {openPage, stored}},
	) => {
		await openPage()({[SEPARATE_MAINTENANCE]: "true"});
		const [first, second] = [openPage(), openPage()];
		const route = {"guard.griefing": {enabled: true, maintenance: true}};
		await first({[PLUGIN_NOTIFICATIONS]: route});
		const changes = {
			[SEPARATE_MAINTENANCE]: "false",
			...withPatch && {[PLUGIN_NOTIFICATIONS]: {"other.notice": on}},
		};
		await expect(second(changes)).rejects.toThrow("Changed since your review: Plugin notifications.");
		expect(stored(SEPARATE_MAINTENANCE)).toBe(true);
		expect(stored(PLUGIN_NOTIFICATIONS)).toEqual(route);
		await openPage()(changes);
		expect(stored(SEPARATE_MAINTENANCE)).toBe(false);
		expect(stored(PLUGIN_NOTIFICATIONS)).toEqual({...route, ...withPatch && {"other.notice": on}});
	});

	test("a switch to one channel cannot redirect a newly enabled built-in staff alert", async ({cluster}) => {
		const {openPage, stored} = cluster;
		await openPage()({[SEPARATE_MAINTENANCE]: "true"});
		const [first, second] = [openPage(), openPage()];
		await first({[AUTOSAVES]: "true"});
		await expect(second({[SEPARATE_MAINTENANCE]: "false"})).rejects.toThrow("Changed since your review: Autosaves");
		expect(stored(SEPARATE_MAINTENANCE)).toBe(true);
		expect(stored(AUTOSAVES)).toBe(true);
	});

	test("an older tab cannot switch modes without reviewing the plugin choices", async ({cluster}) => {
		const current = cluster.stored(SEPARATE_MAINTENANCE);
		const old = new ControllerSettingsSaveRequest({[SEPARATE_MAINTENANCE]: String(!current)},
			{[SEPARATE_MAINTENANCE]: Boolean(current)});
		await expect(cluster.call(old)).rejects.toThrow("Reload the dashboard");
		expect(cluster.stored(SEPARATE_MAINTENANCE)).toBe(current);
	});

	test("the second save of the same plugin event is refused, and another event is kept", async ({cluster}) => {
		const {openPage, stored} = cluster;
		const [first, second, third] = [openPage(), openPage(), openPage()];
		await first({[PLUGIN_NOTIFICATIONS]: {"a.one": on}});
		await expect(second({[PLUGIN_NOTIFICATIONS]: {"a.one": {...on, maintenance: true}}}))
			.rejects.toThrow("Plugin notifications changed: a.one.");
		expect(await third({[PLUGIN_NOTIFICATIONS]: {"b.two": on}})).toEqual({
			[PLUGIN_NOTIFICATIONS]: JSON.stringify({"a.one": on, "b.two": on}),
		});
		expect(stored(PLUGIN_NOTIFICATIONS)).toEqual({"a.one": on, "b.two": on});
	});

	test("a plugin event patch sent as JSON still preserves other events", async ({cluster: {openPage, stored}}) => {
		const [first, second] = [openPage(), openPage()];
		await first({[PLUGIN_NOTIFICATIONS]: {"a.one": on}});
		await second({[PLUGIN_NOTIFICATIONS]: JSON.stringify({"b.two": on})});
		expect(stored(PLUGIN_NOTIFICATIONS)).toEqual({"a.one": on, "b.two": on});
	});

	test("each can save a setting that the other did not touch", async ({cluster: {openPage, stored}}) => {
		const [first, second] = [openPage(), openPage()];
		await first({[GAME_PREFIX]: "[Theirs]", [TO_DISCORD]: "false"});
		await second({[INVITE]: "ours"});
		expect([stored(GAME_PREFIX), stored(TO_DISCORD), stored(INVITE)]).toEqual(["[Theirs]", false, "ours"]);
	});
});

describe("A refusal tells the admin why, and is not logged as a failure of the controller", () => {
	const events = (from: number, count: number) => Object.fromEntries(
		Array.from({length: count}, (_, i) => [`a.event_${from + i}`, on]),
	);
	const wording = (override: string) => JSON.stringify({"a.one": {schema: "", override}});

	test.for<[string, ControllerSettingsSaveRequest["fields"], ControllerSettingsSaveRequest["fields"], string]>([
		["a changed setting", {[GAME_PREFIX]: "[Theirs]"}, {[GAME_PREFIX]: "[Ours]"}, "In-game prefix"],
		["a changed plugin event", {[PLUGIN_NOTIFICATIONS]: {"a.one": on}},
			{[PLUGIN_NOTIFICATIONS]: {"a.one": {...on, maintenance: true}}}, "a.one"],
		["a changed plugin template", {[PLUGIN_TEMPLATES]: wording("Theirs")},
			{[PLUGIN_TEMPLATES]: wording("Ours")}, "a.one"],
		["an invalid prefix", {}, {[GAME_PREFIX]: "[gps=1,2]"}, "plain text"],
		["an unfinished plugin template", {}, {[PLUGIN_TEMPLATES]: wording(" ")}, "Enter a message"],
		["an invalid plugin event", {}, {[PLUGIN_NOTIFICATIONS]: {unnamed: on}}, "Expected plugin.event"],
		["more plugin events than fit, with those of another admin", {[PLUGIN_NOTIFICATIONS]: events(0, 200)},
			{[PLUGIN_NOTIFICATIONS]: events(200, 200)}, `Expected up to ${MAX_PLUGIN_NOTICES}`],
		["a setting that this page does not have", {}, {"controller.name": "Ours", [GAME_PREFIX]: "[Ours]"},
			"Unexpected setting"],
		["a value of the wrong kind", {}, {[DEFAULT_SERVER]: {}}, "Expected a setting value"],
	])("%s", async ([, theirs, ours, reason], {cluster: {openPage, controller}}) => {
		const [first, second] = [openPage(), openPage()];
		if (Object.keys(theirs).length) { await first(theirs); }
		const before = controller.config.toRemote("control");
		const refusal: unknown = await second(ours).catch((error: unknown) => error);
		expect(refusal).toBeInstanceOf(ValidationError);
		expect(String(refusal)).toContain(reason);
		expect(controller.config.toRemote("control")).toEqual(before);
	});
});

test("damaged stored templates are our failure, also when the page has read the same", async ({cluster}) => {
	const {config} = cluster.controller;
	vi.spyOn(config, "toRemote").mockReturnValue({...config.toRemote("control"), [PLUGIN_TEMPLATES]: "not json"});
	const failure: unknown = await cluster.openPage()({[PLUGIN_TEMPLATES]: "{}"}).catch((error: unknown) => error);
	expect(failure).toBeInstanceOf(Error);
	expect(failure).not.toBeInstanceOf(ValidationError);
});

test("a tab from before an update, which does not send what was reviewed, is asked to reload", async ({cluster}) => {
	const {call, stored} = cluster;
	const old = new ControllerSettingsSaveRequest({[GAME_PREFIX]: "[Ours]", [TEMPLATE]: "Ours {content}"},
		{[TEMPLATE]: DEFAULT_TEMPLATE});
	const refusal: unknown = await call(old).catch((error: unknown) => error);
	expect(refusal).toBeInstanceOf(ValidationError);
	expect(String(refusal)).toMatch(/This page is older than the controller\. .*Reload the dashboard\.$/);
	expect([stored(GAME_PREFIX), stored(TEMPLATE)]).toEqual(["[discord]", DEFAULT_TEMPLATE]);
});

describe("The bot token", () => {
	const secret = "mock.private.token";

	test("is not stored, named or logged when the save it is in is refused", async ({cluster}) => {
		const {openPage, stored, logger} = cluster;
		const [first, second] = [openPage(), openPage()];
		await first({[GAME_PREFIX]: "[Theirs]"});
		const refusal = await second({[GAME_PREFIX]: "[Ours]", [TOKEN]: secret}).catch(String);
		expect(refusal).toContain("Changed since your review: In-game prefix.");
		const logged = Object.values(logger).flatMap(log => log.mock.calls);
		expect(JSON.stringify([refusal, logged])).not.toContain(secret);
		expect(stored(TOKEN)).toBeNull();
	});

	test("alone has nothing to compare, because the page cannot read it", () => {
		expect(controllerSettingsRequest({[TOKEN]: secret}, () => null)).toBeNull();
	});

	test("is omitted from the reply even when the rest of the batch is returned", async ({cluster}) => {
		vi.spyOn(DiscordBot.prototype, "connect").mockResolvedValue(true);
		const result = await cluster.openPage()({[TOKEN]: secret, [TO_DISCORD]: "false", [GAME_PREFIX]: "[Ours]"});
		expect(result).toEqual({[TO_DISCORD]: false, [GAME_PREFIX]: "[Ours]"});
	});
});
