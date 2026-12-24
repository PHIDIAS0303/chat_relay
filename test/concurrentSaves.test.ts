import type {ControllerConfigFields} from "@clusterio/lib";
import {describe, expect, test as base} from "vitest";
import {DEFAULT_TEMPLATE} from "../index.js";
import {TemplateSaveRequest} from "../lib/templateSave.js";
import {PLUGIN_NOTIFICATIONS} from "../lib/pluginSettings.js";
import {templateRequest} from "../lib/settingsSave.js";
import {
	DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, DEFAULT_SERVER, DETECT_TRANSFERS, GAME_PREFIX, INVITE, PING_COORDINATES,
	TEMPLATE, TO_DISCORD, TOKEN, keyOf, valuesOf,
} from "../lib/settings.js";
import {startController} from "./controller.js";

const OURS = "100000000000000010";
const THEIRS = "100000000000000020";

const test = base.extend("cluster", async ({}, {onCleanup}) => {
	const cluster = await startController();
	onCleanup(() => cluster.hooks.shutdown.invoke());
	const config = cluster.controller.config;
	/** The page of one admin: it reads the settings now, and saves later. */
	const openPage = () => {
		const read = new Map(valuesOf(null, config.toRemote("control")));
		return (fields: TemplateSaveRequest["fields"]) => (
			cluster.call(templateRequest(fields, (owner, field) => read.get(keyOf(owner, field)) ?? null)!)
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
		[TEMPLATE, "Theirs {content}", "Ours {content}", "Message template"],
	])("the second save of %s is refused by its name on the page", async (
		[field, theirs, ours, name], {cluster: {openPage, stored}},
	) => {
		const [first, second] = [openPage(), openPage()];
		await first({[field]: theirs});
		const kept = stored(field);
		await expect(second({[field]: ours, [DETECT_TRANSFERS]: "false"})).rejects.toThrow(
			`Changed since your review: ${name}. Your edits are kept. Review them again.`,
		);
		expect(stored(field)).toBe(kept);
		expect(stored(DETECT_TRANSFERS)).toBe(true);
	});

	test("the second save of the same plugin event is refused, and another event is kept", async ({cluster}) => {
		const {openPage, stored} = cluster;
		const on = {enabled: true, maintenance: false};
		const [first, second, third] = [openPage(), openPage(), openPage()];
		await first({[PLUGIN_NOTIFICATIONS]: {"a.one": on}});
		await expect(second({[PLUGIN_NOTIFICATIONS]: {"a.one": {...on, maintenance: true}}}))
			.rejects.toThrow("Plugin notifications changed: a.one.");
		await third({[PLUGIN_NOTIFICATIONS]: {"b.two": on}});
		expect(stored(PLUGIN_NOTIFICATIONS)).toEqual({"a.one": on, "b.two": on});
	});

	test("each can save a setting that the other did not touch", async ({cluster: {openPage, stored}}) => {
		const [first, second] = [openPage(), openPage()];
		await first({[GAME_PREFIX]: "[Theirs]", [TO_DISCORD]: "false"});
		await second({[INVITE]: "ours"});
		expect([stored(GAME_PREFIX), stored(TO_DISCORD), stored(INVITE)]).toEqual(["[Theirs]", false, "ours"]);
	});
});

test("a tab from before an update, which does not send what was reviewed, is asked to reload", async ({cluster}) => {
	const {call, stored} = cluster;
	const old = new TemplateSaveRequest({[GAME_PREFIX]: "[Ours]", [TEMPLATE]: "Ours {content}"},
		{[TEMPLATE]: DEFAULT_TEMPLATE});
	await expect(call(old)).rejects.toThrow(/^This page is older than the controller\. .*Reload the dashboard\.$/);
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
		expect(templateRequest({[TOKEN]: secret}, () => null)).toBeNull();
	});
});
