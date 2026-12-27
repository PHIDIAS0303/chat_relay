import {expect, vi} from "vitest";
import {PluginTemplateSourcesRequest} from "../lib/notices.js";
import {PLUGIN_NOTIFICATIONS} from "../lib/pluginSettings.js";
import {PLUGIN_TEMPLATES, pluginSchema, storedTemplates} from "../lib/pluginTemplates.js";
import {ControllerSettingsSaveRequest} from "../lib/settingsMessages.js";
import {CHAT} from "./controllerFixtures.js";
import {demoPlugin} from "./demoPlugin.js";
import {it, read} from "./remoteCtl.js";
import {settled} from "./settled.js";

const FOUND = {template: "Found {what}", example: {what: "ore"}};
const LAYOUT = "[{instance_name}] {content}";
const EDIT = ["events", "set", "demo.found", "--body", "Delivery of {what}", "--route", "regular"];

it("keeps the existing settings dry-run and JSON result", async ({start, terminal}) => {
	const cluster = await start();
	const {run} = terminal(cluster);
	expect(await run("set", "discord-to-factorio", "off", "--dry-run")).toEqual({
		dryRun: true, changes: ["controller/chat_relay.discord_to_factorio"],
	});
	expect(cluster.controller.config.get("chat_relay.discord_to_factorio")).toBe(true);
});

it("discovers the event, previews and saves one edit, and renders it after a restart", async (
	{terminal, start, discord},
) => {
	const demo = demoPlugin(FOUND);
	const cluster = await start({"chat_relay.message_template": LAYOUT}, {others: demo.others});
	const {run, send} = terminal(cluster);
	const events = await run("events", "list");
	expect(events).toMatchObject({
		layout: LAYOUT, events: [{key: "demo.found", fields: {what: "ore"}, template: "Found {what}", delivery: "Off"}],
	});
	const preview = await run(...EDIT);
	expect(preview).toMatchObject({
		applied: false, review: expect.any(String),
		after: {delivery: "Chat", override: {mode: "body", text: "Delivery of {what}"}},
	});
	expect(send.mock.calls.some(([r]) => r instanceof ControllerSettingsSaveRequest)).toBe(false);
	expect(await run("events", "list")).toEqual(events);
	expect(discord.messages).toEqual([]);
	expect(await run(...EDIT, "--apply", preview.review)).toMatchObject({applied: true});
	expect(send.mock.calls.filter(([r]) => r instanceof ControllerSettingsSaveRequest)).toHaveLength(1);
	expect(discord.messages).toEqual([]);

	const restored = await cluster.restart();
	const ctl = terminal(restored);
	expect(await ctl.run("events", "list")).toMatchObject({
		events: [{delivery: "Chat", override: {mode: "body", text: "Delivery of {what}"}}],
	});
	demo.send(restored.records[0], {what: "uranium"});
	await settled();
	expect(discord.messages).toEqual([{channel: CHAT, text: "[Instance 1] Delivery of uranium"}]);

	const reset = ["events", "set", "demo.found", "--reset"];
	await ctl.run(...reset, "--apply", (await ctl.run(...reset)).review);
	expect(await ctl.run("events", "list")).toMatchObject({events: [{delivery: "Chat", override: null}]});
});

it("refuses a changed definition, layout, value or same-event edit and preserves unrelated edits", async (
	{terminal, start},
) => {
	const cluster = await start({}, {others: demoPlugin(FOUND).others});
	const {run, send} = terminal(cluster);
	const {config} = cluster.controller;
	const {review} = await run(...EDIT);
	const full = ["events", "set", "demo.found", "--full", "Changed {what}"];
	await expect(run(...full, "--apply", review)).rejects.toThrow(/review/i);
	config.set("chat_relay.message_template", LAYOUT);
	await expect(run(...EDIT, "--apply", review)).rejects.toThrow(/review/i);
	config.set("chat_relay.message_template", "{content}");
	const active = await cluster.call(new PluginTemplateSourcesRequest());
	send.mockImplementationOnce(async () => ({...active, events: [{...active.events[0], template: "New {what}"}]}));
	await expect(run(...EDIT, "--apply", review)).rejects.toThrow(/review/i);
	config.set(PLUGIN_NOTIFICATIONS, {"other.light": {enabled: true, maintenance: false}});
	const other = {schema: "", override: "Other"};
	config.set(PLUGIN_TEMPLATES, JSON.stringify({"other.light": other}));
	await run(...EDIT, "--apply", review);
	expect(storedTemplates(config.get(PLUGIN_TEMPLATES))["other.light"]).toEqual(other);
	expect(config.get(PLUGIN_NOTIFICATIONS)).toHaveProperty(["other.light", "enabled"], true);
	const reset = ["events", "set", "demo.found", "--reset"];
	const old = await run(...reset);
	await run(...full, "--apply", (await run(...full)).review);
	await expect(run(...reset, "--apply", old.review)).rejects.toThrow(/review/i);
	expect(await run("events", "list")).toMatchObject({
		events: [{override: {mode: "full", text: "Changed {what}"}}],
	});
});

it("denies a read-only save and rejects invalid edits before sending a write", async ({terminal, start}) => {
	const cluster = await start({}, {others: demoPlugin(FOUND).others});
	const {run, send} = terminal(cluster, [read]);
	for (const args of [[], ["--body", " "], ["--body", "no field"], ["--full", "{what}", "--reset"],
		["--route", "maintenance"], ["--route", "nonsense"], ["--full", "{what}".repeat(34)]]) {
		await expect(run("events", "set", "demo.found", ...args)).rejects.toThrow();
	}
	expect(send.mock.calls.some(([r]) => r instanceof ControllerSettingsSaveRequest)).toBe(false);
	await expect(run(...EDIT, "--apply", (await run(...EDIT)).review)).rejects.toThrow("Permission denied");
	expect(await run("events", "list")).toMatchObject({events: [{delivery: "Off", override: null}]});
});

it("lists no events with no plugins and never saves an unknown event", async ({start, terminal}) => {
	const {run} = terminal(await start());
	expect(await run("events", "list")).toMatchObject({events: []});
	await expect(run(...EDIT)).rejects.toThrow(/not found/i);
});

it("uses the plugin defaults and changes only its destination when asked", async ({terminal, start}) => {
	const demo = demoPlugin({...FOUND, defaults: {enabled: true}});
	const cluster = await start({"chat_relay.separate_maintenance_channel": true}, {others: demo.others});
	const {run} = terminal(cluster);
	expect(await run("events", "list")).toMatchObject({events: [{delivery: "Chat", savedRoute: null}]});
	for (const [route, delivery] of [["both", "Both"], ["maintenance", "Maintenance"], ["off", "Off"]]) {
		const args = ["events", "set", "demo.found", "--route", route];
		const {review} = await run(...args);
		await run(...args, "--apply", review);
		expect(await run("events", "list")).toMatchObject({events: [{delivery, override: null}]});
	}
});

it("never replays a lost save response and reports how to read the result", async ({terminal, start}) => {
	const cluster = await start({}, {others: demoPlugin(FOUND).others});
	const {run, send} = terminal(cluster);
	const {review} = await run(...EDIT);
	const handle = send.getMockImplementation()!;
	send.mockImplementation(async request => {
		const reply = await handle(request);
		if (request instanceof ControllerSettingsSaveRequest) { throw new Error("private transport details"); }
		return reply;
	});
	await expect(run(...EDIT, "--apply", review)).rejects.toThrow(/Check events list/);
	expect(send.mock.calls.filter(([r]) => r instanceof ControllerSettingsSaveRequest)).toHaveLength(1);
	expect(await run("events", "list")).toMatchObject({events: [{delivery: "Chat"}]});
});

it("reviews the template itself even when its rendered timestamp changes", async ({start, terminal}) => {
	const {others} = demoPlugin({...FOUND, template: "{datetime} Found {what}"});
	const {run} = terminal(await start({}, {others}));
	const list = () => run<{events: {sample: string}[]}>("events", "list");
	const before = await list();
	const {review} = await run(...EDIT);
	vi.setSystemTime(Date.now() + 1_000);
	expect((await list()).events[0].sample).not.toBe(before.events[0].sample);
	expect(await run(...EDIT, "--apply", review)).toMatchObject({applied: true});
	expect(await list()).toMatchObject({events: [{override: {text: "Delivery of {what}"}}]});
});

it.for([
	{args: ["--route", "regular"], field: "template"},
	{args: ["--route", "regular", "--reset"], field: "template"},
	{args: ["--body", "Report {what}"], field: "route"},
])("rejects a simultaneous edit to this event's $field with $args", async (
	{args, field}, {terminal, start},
) => {
	const cluster = await start({}, {others: demoPlugin(FOUND).others});
	const {run, send} = terminal(cluster);
	const edit = ["events", "set", "demo.found", ...args];
	const {review} = await run(...edit);
	const handle = send.getMockImplementation()!;
	const config = cluster.controller.config;
	const draft = JSON.stringify({"demo.found": {override: "Changed {what}", schema: pluginSchema(FOUND.example)}});
	const route = {"demo.found": {enabled: true, maintenance: false}};
	send.mockImplementation(async request => {
		if (request instanceof ControllerSettingsSaveRequest) {
			if (field === "template") {
				config.set(PLUGIN_TEMPLATES, draft);
			} else {
				config.set(PLUGIN_NOTIFICATIONS, route);
			}
		}
		return handle(request);
	});
	await expect(run(...edit, "--apply", review)).rejects.toThrow(/review/i);
	const changed = field === "template";
	expect(await run("events", "list")).toMatchObject({events: [{
		override: changed ? {text: "Changed {what}"} : null, delivery: changed ? "Off" : "Chat",
	}]});
});
