import {Check as matches} from "@sinclair/typebox/value";
import {describe, expect, it, vi} from "vitest";
import {analyzeTemplate} from "../../lib/templateEditor.js";
import {MessageTemplate} from "../../lib/messages.js";
import {sampleValues} from "../../lib/samples.js";
import {PluginNoticesRequest, PluginTemplatesRequest, PluginTemplateSourcesRequest} from "../../lib/notices.js";
import {discoverNotices} from "../../lib/pluginEvents.js";
import {
	changedChoices, choices, describeDelivery, storedChoices, withDefaults,
} from "../../lib/pluginSettings.js";
import {controllerContext, instanceRecord} from "../fakes.js";
import {mockLogger} from "../logger.js";

const off = {enabled: false, maintenance: false};
const chat = {enabled: true, maintenance: false};
const maintenance = {enabled: true, maintenance: true};
const both = {enabled: true, maintenance: true, both: true};

async function offer(chatRelay: unknown, name = "demo") {
	const plugin = {name, controllerEntrypoint: "controller"};
	const logger = mockLogger();
	const warn = vi.spyOn(logger, "warn");
	const loaded = new Set([plugin]);
	const instances = new Map([[1, instanceRecord({id: 1})]]);
	let enabled = true;
	const notices = discoverNotices(controllerContext({
		controller: {config: {get: () => enabled}, pluginInfos: [plugin], loadedPlugins: loaded, instances},
		plugins: {checkEnabled: () => true, waitFor: async () => ({chatRelay})}, logger,
	}), async () => {}, new AbortController().signal);
	const offers = await notices.offers();
	expect(matches(PluginTemplatesRequest.Response.jsonSchema, offers)).toBe(true);
	expect(matches(PluginNoticesRequest.Response.jsonSchema, await notices())).toBe(true);
	const warnings = () => warn.mock.calls.map(([text]) => String(text));
	return {notices, offers, instances, unload: () => loaded.clear(), turnOff: () => { enabled = false; }, warnings};
}
const event = (defaults?: unknown) => ({events: {found: {subscribe: () => {}, template: "Found it", defaults}}});

it("offers editable source only to dashboards that request it", async () => {
	const {notices, offers} = await offer({events: {arrival: {
		subscribe: () => {}, template: "{ship} arrived at {target}", example: {ship: "One", target: "One"},
	}}});
	const editable = await notices.offers(true);
	expect(matches(PluginTemplateSourcesRequest.Response.jsonSchema, editable)).toBe(true);
	expect(editable.events[0].template).toBe("{ship} arrived at {target}");
	expect(offers.events[0]).not.toHaveProperty("template");
});

describe("the default choice of an event", () => {
	it("is off unless its author says otherwise", async () => {
		for (const [defaults, choice] of [
			[undefined, undefined], [{}, undefined], [{enabled: false}, undefined], [{later: "option"}, undefined],
			[{enabled: true}, chat], [{enabled: true, channel: "chat"}, chat],
			[{enabled: true, channel: "maintenance"}, maintenance], [{enabled: true, channel: "both"}, both],
			[{channel: "maintenance"}, {enabled: false, maintenance: true}],
		]) {
			const {notices, offers} = await offer(event(defaults));
			expect([defaults, notices.defaults()["demo.found"]]).toEqual([defaults, choice]);
			expect(offers.events[0].initial).toEqual(choice);
		}
	});

	it("tells the author about a default that cannot be used", async () => {
		for (const [defaults, problem] of [
			["on", "needs defaults as an object"], [{enabled: "yes"}, "needs defaults.enabled to be true or false"],
			[{channel: "general"}, "needs defaults.channel to be chat, maintenance or both"],
		]) {
			const {offers, warnings} = await offer(event(defaults));
			expect(offers.events.map(({key, initial}) => [key, initial])).toEqual([["demo.found", undefined]]);
			expect(warnings()).toEqual([expect.stringContaining(`demo: found starts off because it ${problem}`)]);
		}
	});

	it("never overrules what an admin saved", () => {
		for (const saved of [off, chat, maintenance, both]) {
			for (const initial of [chat, maintenance, both]) {
				const choice = withDefaults({"demo.found": saved}, {"demo.found": initial}, true);
				expect(choice).toEqual({"demo.found": saved});
			}
		}
	});

	it("keeps moderator messages out of regular chat until there is a maintenance channel", () => {
		const key = "demo.found";
		expect(withDefaults({}, {[key]: maintenance}, true)[key]).toEqual(maintenance);
		expect(withDefaults({}, {[key]: maintenance}, false)[key]).toEqual({enabled: false, maintenance: true});
		expect(withDefaults({}, {[key]: both}, false)[key]).toEqual(both);
		expect(withDefaults({}, {[key]: chat}, false)[key]).toEqual(chat);
	});

	it("stays off after an admin turns it off and the controller restarts", () => {
		const patch = changedChoices({}, {"demo.found": off});
		expect(patch).toEqual({"demo.found": off});
		// Clusterio writes the object as JSON and the migration reads it again.
		const restarted = storedChoices(JSON.parse(JSON.stringify(choices({...patch}))));
		expect(withDefaults(restarted, {"demo.found": chat}, false)).toEqual({"demo.found": off});
	});

	it("keeps every readable Off, and turns an entry off that cannot be read", () => {
		const kept = {"demo.found": off, "demo.other": both};
		for (const broken of [{enabled: false}, {...chat, later: 1}, "on", null]) {
			expect(storedChoices({...kept, "demo.broken": broken})).toEqual({...kept, "demo.broken": off});
		}
		expect(storedChoices({...kept, "not a key": chat, "a.b.c": chat})).toEqual(kept);
		for (const unreadable of ["{", [], 5]) { expect(storedChoices(unreadable)).toEqual({}); }
		const many = Object.fromEntries(Array.from({length: 300}, (_, i) => (
			[`demo.e_${String(i).padStart(3, "0")}`, chat]
		)));
		const read = storedChoices({...many, "demo.found": off});
		expect(Object.keys(read)).toHaveLength(301);
		expect(choices(read)).toEqual(read);
		expect([read["demo.e_255"], read["demo.e_256"], read["demo.found"]]).toEqual([chat, off, off]);
	});

	it("says where an event goes now", () => {
		const key = "demo.found";
		const say = (saved: typeof off | undefined, initial: typeof off, separate: boolean) => (
			describeDelivery(key, saved ? {[key]: saved} : {}, {[key]: initial}, separate)
		);
		expect(say(undefined, maintenance, false)).toBe("Waits for a maintenance channel");
		expect(say(undefined, maintenance, true)).toBe("Maintenance");
		expect(say(maintenance, off, false)).toBe("Chat");
		expect(say(both, off, true)).toBe("Both");
		expect(say(off, chat, true)).toBe("Off");
	});

	it("does not let events that are off use up the places for enabled ones", () => {
		const many = (count: number, choice: object) => (
			Object.fromEntries(Array.from({length: count}, (_, i) => [`demo.event_${i}`, choice]))
		);
		expect(Object.keys(choices(many(300, off)))).toHaveLength(300);
		expect(() => choices(many(257, chat))).toThrow("256");
	});

	it("ends with its plugin", async () => {
		const {notices, turnOff} = await offer(event({enabled: true}));
		expect(notices.defaults()).toEqual({"demo.found": chat});
		turnOff();
		expect(notices.defaults()).toEqual({});
	});
});

describe("a variable that a plugin offers to every template", () => {
	const servers = {serverVariables: {
		display_name: (instance: {id: number}) => (instance.id === 1 ? "Main *server*" : ""),
		resets: () => 1250, broken: () => { throw new Error("private"); }, link: () => "https://example.com",
	}};

	it("works in chat, built-in events, plugin events and the shared layout", async () => {
		const {notices} = await offer({...servers, ...event()});
		const instance = {id: 1, catalog: notices.catalog};
		const layout = "[{demo.display_name}] {content} {demo.resets}";
		expect(MessageTemplate.forEvent("CHAT", layout, null, {instance}).renderChat("Nauvis", "hi", 0))
			.toBe("[Main \\*server\\*] hi 1,250");
		expect(MessageTemplate.forEvent("JOIN", "{content}", "{demo.display_name}: {user}", {
			instance, values: sampleValues("JOIN"),
		}).render("Nauvis", "", 0)).toBe("Main \\*server\\*: Ada");
		expect(MessageTemplate.renderEvent(layout, {template: "hi", values: {}}, {
			instance, instanceName: "Nauvis", seconds: 0, registration: notices.catalog.providers.get("demo.found"),
		})).toBe("[Main \\*server\\*] Found it 1,250");
	});

	it("stops calling a server variable as soon as the instance disappears or the plugin is disabled", async () => {
		const name = vi.fn(() => "Hub");
		const {notices, instances, turnOff} = await offer({serverVariables: {name}});
		const format = MessageTemplate.forEvent("JOIN", "<{demo.name}> {content}", null, {
			instance: {catalog: notices.catalog, id: 1},
		});
		const render = () => format.render("Nauvis", "hi", 0);
		expect(render()).toBe("<Hub> hi");
		instances.clear();
		expect(render()).toBe("<> hi");
		instances.set(1, instanceRecord({id: 1}));
		turnOff();
		expect(render()).toBe("<> hi");
		expect(name).toHaveBeenCalledOnce();
	});

	it("leaves a blank without its plugin, for a host and when its function fails", async () => {
		const {notices, warnings, unload} = await offer(servers);
		const instance = {id: 1, catalog: notices.catalog};
		const render = (name: string) => (
			MessageTemplate.forEvent("JOIN", `<{${name}}> {content}`, null, {instance}).render("Nauvis", "hi", 0)
		);
		for (const name of ["demo.broken", "demo.broken", "demo.link", "demo.gone", "other.name"]) {
			expect(render(name)).toBe("<> hi");
		}
		const host = MessageTemplate.forEvent("HOST", "<{demo.display_name}> {content}", null, {});
		expect(host.hostNotice("East", "connect", 0)).toBe("<> **HOST East CONNECTED**");
		expect(warnings()).toEqual([
			expect.stringContaining("demo: the variable broken has no usable value"),
			expect.stringContaining("demo: the variable link has no usable value"),
		]);
		expect(warnings().join()).not.toContain("private");
		unload();
		expect(render("demo.display_name")).toBe("<> hi");
	});

	it("is offered to the dashboard by its full name", async () => {
		const {offers} = await offer(servers);
		expect(offers.events).toEqual([]);
		expect(offers.variables).toEqual([
			{name: "demo.broken", example: "broken"}, {name: "demo.display_name", example: "display name"},
			{name: "demo.link", example: "link"}, {name: "demo.resets", example: "resets"},
		]);
		expect(analyzeTemplate("{demo.display_name} {content}").unknown).toEqual([]);
	});

	it("tells the author what is wrong with one variable and keeps the others", async () => {
		const {offers, warnings} = await offer({serverVariables: {Name: () => "a", fixed: "text", good: () => "b"}});
		expect(offers.variables.map(({name}) => name)).toEqual(["demo.good"]);
		expect(warnings()).toEqual([
			expect.stringContaining("demo: a variable name is reserved or not lower_snake_case"),
			expect.stringContaining("demo: the variable fixed needs a function"),
		]);
	});

	it("cannot take over the names of an event's own fields", async () => {
		const {offers, warnings} = await offer(servers, "plugin");
		expect(offers.variables).toEqual([]);
		expect(warnings()).toEqual([
			expect.stringContaining("plugin: a plugin with this name cannot offer server variables"),
		]);
	});
});
