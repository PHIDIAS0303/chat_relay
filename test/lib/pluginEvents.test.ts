import * as lib from "@clusterio/lib";
import migrate from "../../migration.js";
import {plugin as relayPlugin, PluginNoticesRequest} from "../../index.js";
import {describe, expect, it, onTestFinished, vi} from "vitest";
import {discoverNotices} from "../../lib/pluginEvents.js";
import {MessageTemplate} from "../../lib/messages.js";
import {pluginValues} from "../../lib/pluginTemplates.js";
import {anyField, controllerContext} from "../fakes.js";
import {auditChange} from "../../lib/settings.js";
import {mockLogger} from "../logger.js";
import {changedChoices, choices, PLUGIN_NOTIFICATIONS} from "../../lib/pluginSettings.js";

const owner = "surface_export";
const key = "surface_export.export_finished";
const event = {
	name: "export_finished", label: "Surface export finished", description: "Notify when an export finishes.",
	message: "Surface export finished for {surface}", sample: {surface: "Nauvis"},
};

function harness(events: unknown[] = [event], enabled = true) {
	const signal = new AbortController();
	const plugin = {name: owner, controllerEntrypoint: "controller", instanceEntrypoint: "instance"};
	const flags = {controller: true, instance: true, template: false};
	const source = {
		id: 1, status: "running",
		config: {get: (field: string) => (field === "instance.is_template" ? flags.template : flags.instance)},
	};
	const instances = new Map([[1, source]]);
	const loadedPlugins = new Set([plugin]);
	const deliver = vi.fn(async () => {});
	const warn = vi.fn();
	const cleanup = vi.fn();
	let emit!: (instance: typeof source, name: string, data: unknown, icons?: unknown) => Promise<void>;
	const subscribe = vi.fn((publish: typeof emit) => { emit = publish; return cleanup; });
	const waitFor = vi.fn(async (): Promise<{chatRelayV1?: object}> => ({chatRelayV1: {events, subscribe}}));
	const context = controllerContext({
		controller: {pluginInfos: [plugin], loadedPlugins, instances, config: {get: () => flags.controller}},
		plugins: {checkEnabled: () => enabled, waitFor}, logger: {warn},
	});
	const discover = () => discoverNotices(context, deliver, signal.signal);
	const send = async (data: unknown = event.sample, name = event.name, from = source) => emit(from, name, data);
	return {
		discover, send, publish: () => emit, source, instances, flags, loadedPlugins, waitFor,
		deliver, warn, signal, cleanup, subscribe,
	};
}

describe("Controller plugin notifications v1", () => {
	it("keeps literal Discord syntax as text when an admin edits the inherited message", async () => {
		const message = "**Guests** <@123456789012345678> {surface} {content}";
		const sample = {...event.sample, content: "Ada"};
		const notices = harness([{...event, message, sample}]).discover();
		const {events: [row]} = await notices.offers(true);
		expect(row.template).toContain("{surface} {plugin.content}");
		const edited = MessageTemplate.forPlugin("{content}", `${row.template}!`, {values: pluginValues(row.fields)});
		expect(edited.render("One", row.sample, 0)).toBe(`${row.sample}!`);
		expect((await notices.offers()).events[0]).not.toHaveProperty("template");
	});

	it("offers the original sentence when escaping the legacy default would exceed the limit", async () => {
		const message = `${"A".repeat(188)} {content}`;
		const notices = harness([{...event, message, sample: {content: "Ada"}}]).discover();
		expect((await notices.offers(true)).events[0].template).toBe("{content}");
	});

	it("round trips the real Clusterio field across a restart, and rejects an invalid route", () => {
		lib.addPluginConfigFields([relayPlugin as lib.PluginNodeEnvInfo]);
		const config = new lib.ControllerConfig("controller");
		expect(config.get(PLUGIN_NOTIFICATIONS)).toEqual({});
		const value = {[key]: {enabled: true, maintenance: true}};
		anyField(config).set(PLUGIN_NOTIFICATIONS, JSON.stringify(value), "control");
		const restored = lib.ControllerConfig.fromJSON(config.toJSON(), "controller");
		expect(restored.get(PLUGIN_NOTIFICATIONS)).toEqual(value);
		const invalid = JSON.stringify({[key]: {channel: "other"}});
		expect(() => anyField(restored).set(PLUGIN_NOTIFICATIONS, invalid, "control")).toThrow();
		expect(restored.get(PLUGIN_NOTIFICATIONS)).toEqual(value);
		expect(PluginNoticesRequest.permission).toBe("core.controller.get_config");
		migrate({
			hooks: {controllerConfig: lib.ControllerConfig.pluginMigrations}, logger: mockLogger(),
		} as unknown as lib.MigrationContext);
		const malformed = lib.ControllerConfig.fromJSON({
			...config.toJSON(), [PLUGIN_NOTIFICATIONS]: {[key]: {enabled: "false", maintenance: false}},
		}, "controller");
		anyField(malformed).stage("chat_relay.notify_autosaves", "true", "control");
		malformed.commitStaging();
		expect(malformed.get(PLUGIN_NOTIFICATIONS)).toEqual({[key]: {enabled: false, maintenance: false}});
		expect(lib.ControllerConfig.fromJSON(config.toJSON(), "controller").get(PLUGIN_NOTIFICATIONS)).toEqual(value);
	});

	it("patches only edited keys and reuses a cleared slot in a full controller map", () => {
		lib.addPluginConfigFields([relayPlugin as lib.PluginNodeEnvInfo]);
		const config = new lib.ControllerConfig("controller");
		const on = {enabled: true, maintenance: false};
		const full = Object.fromEntries(Array.from({length: 256}, (_, i) => [`former.event_${i}`, on]));
		anyField(config).set(PLUGIN_NOTIFICATIONS, JSON.stringify(full), "control");
		expect(() => choices({...full, [key]: on})).toThrow("256");
		const next: typeof full = {...full, [key]: on};
		delete next["former.event_0"];
		const patch = changedChoices(full, next);
		expect(Object.keys(patch)).toEqual(["former.event_0", key]);
		config.stageProp(PLUGIN_NOTIFICATIONS, "former.event_1", {...on, enabled: false}, "control");
		for (const [field, value] of Object.entries(patch)) {
			config.stageProp(PLUGIN_NOTIFICATIONS, field, value, "control");
		}
		config.commitStaging();
		const off = {enabled: false, maintenance: false};
		expect(choices(config.get(PLUGIN_NOTIFICATIONS))).toEqual({
			...next, "former.event_0": off, "former.event_1": off,
		});
	});

	it("discovers a provider, previews locally, validates identity and revokes on removal or shutdown", async () => {
		const {discover, loadedPlugins, source, send, deliver, flags, signal, cleanup, instances} = harness();
		const list = discover();
		expect(await list()).toEqual([{
			owner, key, label: event.label, description: event.description,
			sample: "Surface export finished for Nauvis",
		}]);
		expect(deliver).not.toHaveBeenCalled();
		await send();
		expect(deliver).toHaveBeenCalledWith(source, key, "Surface export finished for Nauvis", expect.any(Function));
		await send(event.sample, "another.export_finished");
		await send(event.sample, event.name, {...source});
		flags.instance = false;
		await send();
		flags.instance = true;
		flags.template = true;
		await send();
		flags.template = false;
		source.status = "stopped";
		await send();
		source.status = "running";
		flags.controller = false;
		expect(await list()).toEqual([]);
		await send();
		flags.controller = true;
		expect(await list()).toHaveLength(1);
		await send();
		instances.clear();
		await send();
		instances.set(1, source);
		loadedPlugins.clear();
		await send();
		expect(await list()).toEqual([]);
		signal.abort();
		expect(cleanup).toHaveBeenCalledOnce();
		await send();
		expect(deliver).toHaveBeenCalledTimes(2);
	});

	it("keeps both optional and isolates a failing provider, including setup and teardown", async () => {
		const absent = harness([], false);
		expect(await absent.discover()()).toEqual([]);
		expect(absent.waitFor).not.toHaveBeenCalled();
		const broken = harness();
		broken.waitFor.mockRejectedValueOnce(new Error("private detail")).mockResolvedValueOnce({});
		expect(await broken.discover()()).toEqual([]);
		expect(await broken.discover()()).toEqual([]);
		broken.subscribe.mockImplementationOnce(() => { throw new Error("private detail"); });
		expect(await broken.discover()()).toEqual([]);
		const list = broken.discover();
		expect(await list()).toHaveLength(1);
		broken.cleanup.mockImplementationOnce(() => { throw new Error("private detail"); });
		broken.signal.abort();
		expect(await list()).toEqual([]);
		expect(JSON.stringify(broken.warn.mock.calls)).not.toContain("private detail");
	});

	it("contains rejected async setup and cleanup without exposing the rejection", async () => {
		const broken = harness();
		broken.subscribe.mockRejectedValueOnce(new Error("private detail"));
		expect(await broken.discover()()).toEqual([]);
		broken.cleanup.mockRejectedValueOnce(new Error("private detail"));
		const list = broken.discover();
		expect(await list()).toHaveLength(1);
		const warned = new Promise(resolve => { broken.warn.mockImplementationOnce(resolve); });
		broken.signal.abort();
		await warned;
		expect(broken.warn).toHaveBeenCalledTimes(2);
		expect(JSON.stringify(broken.warn.mock.calls)).not.toContain("private detail");
	});

	it("rejects duplicate, reserved, unsafe or incompatible declarations before subscribing", async () => {
		for (const events of [
			[event, event], [{...event, name: "core"}], [{...event, name: "a.b"}], [{...event, name: "a ".repeat(60)}],
			[{...event, message: "{wrong}"}], [{...event, sample: {surface: "/tmp/private"}}],
			[{...event, url: "hidden"}], [{...event, label: "<script>alert(1)</script>"}],
			[{...event, message: "{surface} {other}"}], new Array(33).fill(event),
		]) {
			const {discover, subscribe} = harness(events);
			expect(await discover()()).toEqual([]);
			expect(subscribe).not.toHaveBeenCalled();
		}
	});

	it("keeps prototype-looking text literal and refuses object payloads on the v1 text path", async () => {
		const {discover, send, deliver} = harness();
		await discover()();
		await send({surface: "[item=iron-ore] <:custom:123456789012345678>"});
		await send({surface: {category: "item", id: "iron-ore"}});
		expect(deliver).toHaveBeenCalledOnce();
		expect(deliver).toHaveBeenCalledWith(expect.anything(), key,
			"Surface export finished for \\[item=iron-ore\\] \\<:custom:123456789012345678\\>", expect.any(Function));
	});

	it("accepts optional scoped references on text fields while keeping the preview text-only", async () => {
		const {discover, publish, source, deliver, flags} = harness();
		const list = discover();
		const ref = {category: "item", id: "iron-plate"};
		expect((await list())[0].sample).toBe("Surface export finished for Nauvis");
		const send = (from = source) => publish()(from, event.name, {surface: "Iron plate"}, {surface: ref});
		await send({...source});
		flags.instance = false;
		await send();
		flags.instance = true;
		await send();
		ref.id = "switched";
		expect(deliver).toHaveBeenCalledOnce();
		expect(deliver).toHaveBeenCalledWith(source, key, {
			text: "Surface export finished for Iron plate",
			icons: [{offset: 28, category: "item", id: "iron-plate"}],
		}, expect.any(Function));
	});

	it("falls back to text on invalid references without interpreting IDs, paths or Discord markup", async () => {
		for (const ref of [
			null, 7, {category: "fluid", id: "water"}, {category: "item", id: "iron", serverId: "other"},
			...["", "..", "../map", "https://example.invalid", "a\\b", "<:a:123>", "@everyone", "a".repeat(129)]
				.map(id => ({category: "item", id})),
		]) {
			const {discover, publish, source, deliver} = harness();
			await discover()();
			await publish()(source, event.name, event.sample, {surface: ref});
			expect(deliver).toHaveBeenCalledWith(source, key,
				"Surface export finished for Nauvis", expect.any(Function));
		}
	});

	it("keeps valid text if a provider cannot read an optional reference", async () => {
		const {discover, publish, source, deliver, warn} = harness();
		await discover()();
		const fail = () => { throw new Error("private detail"); };
		for (const hints of [
			{get surface() { return fail(); }},
			{surface: {category: "item", get id() { return fail(); }}},
		]) {
			await publish()(source, event.name, event.sample, hints);
		}
		expect(deliver).toHaveBeenCalledTimes(2);
		expect(deliver).toHaveBeenCalledWith(source, key, "Surface export finished for Nauvis", expect.any(Function));
		expect(warn).not.toHaveBeenCalled();
	});

	it("anchors repeated references to escaped fields, never to identical provider text or numbers", async () => {
		const {discover, publish, source, deliver} = harness([{
			...event, message: "*{count} Rare {tier} {tier}", sample: {count: 1, tier: "Rare"},
		}]);
		await discover()();
		const tier = {category: "quality", id: "a".repeat(128)};
		await publish()(source, event.name, {count: 2, tier: "Rare"}, {count: tier, tier, extra: tier});
		expect(deliver).toHaveBeenCalledWith(source, key, {
			text: "\\*2 Rare Rare Rare", icons: [{offset: 9, ...tier}, {offset: 14, ...tier}],
		}, expect.any(Function));
	});

	it("accepts only the declared field names, lengths and primitive types", async () => {
		const invalid = [null, {}, {surface: 1}, {surface: "a\nb"}, {surface: "x".repeat(101)},
			{surface: "https://private.example"}, {surface: "C:\\private"}, {surface: "ok", destination: "a"}];
		for (const payload of invalid) {
			const {discover, send, deliver} = harness();
			await discover()();
			await send(payload);
			expect(deliver).not.toHaveBeenCalled();
		}
		const {discover, send, deliver} = harness([{...event, message: "Done {count}", sample: {count: 1}}]);
		await discover()();
		await send({count: "1"});
		await send({count: 1.5});
		await send({count: 4});
		expect(deliver).toHaveBeenCalledOnce();
		expect(deliver).toHaveBeenCalledWith(expect.anything(), key, "Done 4", expect.any(Function));
	});

	it("escapes markup, neutralizes mentions, limits bursts and keeps errors private", async () => {
		const {discover, send, deliver, warn} = harness();
		await discover()();
		deliver.mockRejectedValueOnce(new Error("private detail"));
		await Promise.all(Array.from({length: 12}, () => send({surface: "**@everyone**"})));
		expect(deliver).toHaveBeenCalledTimes(5);
		expect(deliver).toHaveBeenCalledWith(expect.anything(), key,
			"Surface export finished for \\*\\*@\u200beveryone\\*\\*", expect.any(Function));
		expect(JSON.stringify(warn.mock.calls)).not.toContain("private detail");
		expect(warn.mock.calls.filter(([line]) => String(line).includes("some are not posted"))).toHaveLength(1);
	});

	it("checks a copy of each definition, so that it cannot change after the check", async () => {
		const label = vi.fn(() => "x".repeat(150)).mockReturnValueOnce(event.label);
		const changing = Object.defineProperty({...event}, "label", {enumerable: true, get: label});
		const {discover} = harness([changing]);
		expect(await discover()()).toMatchObject([{label: event.label}]);
	});

	it("names a plugin that sends too fast once, and again when it does so after a pause", async () => {
		vi.useFakeTimers({toFake: ["Date", "performance"]});
		onTestFinished(() => { vi.useRealTimers(); });
		// All events of a plugin share one limit.
		const names = [event.name, "import_finished"];
		const {discover, send, deliver, warn} = harness(names.map(name => ({...event, name})));
		await discover()();
		const burst = async (times: number) => {
			for (let i = 0; i < times; i++) { await send(event.sample, names[i % 2]); }
		};

		await burst(5);
		expect(warn).not.toHaveBeenCalled();
		await burst(3);
		expect(deliver).toHaveBeenCalledTimes(5);
		expect(warn.mock.calls).toEqual([[expect.stringMatching(/surface_export: .*too fast/)]]);

		vi.advanceTimersByTime(5000);
		await burst(6);
		expect(deliver).toHaveBeenCalledTimes(10);
		expect(warn).toHaveBeenCalledTimes(2);
	});

	it("says why a message was not posted, once per event and reason and without its text", async () => {
		const names = ["a", "b", "c", "d", "e", "f"];
		const values = (length: number) => Object.fromEntries(names.map(name => [name, "x".repeat(length)]));
		const {discover, send, deliver, warn} = harness([{
			...event, message: names.map(name => `{${name}}`).join(""), sample: values(1),
		}]);
		await discover()();

		// Exactly 512 characters.
		await send({...values(85), a: "x".repeat(87)});
		expect(deliver).toHaveBeenCalledOnce();
		expect(warn).not.toHaveBeenCalled();

		await send({...values(85), a: "x".repeat(88)});
		await send(values(100));
		expect(warn.mock.calls).toEqual([[expect.stringMatching(/surface_export: export_finished .*512 characters/)]]);

		await send({...values(1), a: "private\ndetail"});
		expect(warn).toHaveBeenCalledTimes(2);
		expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/surface_export: export_finished .*sample/));
		expect(deliver).toHaveBeenCalledOnce();
		expect(JSON.stringify(warn.mock.calls)).not.toMatch(/xx|private/);
	});

	it("audits admin choices without recording provider data", () => {
		const options = {[key]: {enabled: true, maintenance: true}};
		const change = auditChange("Controller", PLUGIN_NOTIFICATIONS, options, {});
		expect(JSON.parse(change!)).toMatchObject({
			before: "No saved choices", after: `${key} · On (Maintenance Only saved)`,
		});
	});
});
