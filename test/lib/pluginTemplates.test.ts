import type {ControllerPluginContext} from "@clusterio/controller";
import {Check as matches} from "@sinclair/typebox/value";
import {describe, expect, it} from "vitest";
import {discoverNotices, type Emit} from "../../lib/pluginEvents.js";
import {
	PLUGIN_TEMPLATES, pluginSchema, pluginTemplates, pluginValues, storedTemplates, validatePluginTemplate,
	type PluginTemplates,
} from "../../lib/pluginTemplates.js";
import {encodeOverride} from "../../lib/templateMode.js";
import {PluginTemplatesRequest} from "../../lib/notices.js";
import {MessageTemplate} from "../../lib/messages.js";
import {TEMPLATE} from "../../lib/settings.js";
import {TemplateSaveRequest} from "../../lib/templateSave.js";
import {exportSettings, parseSeed, seedVersion} from "../../lib/transfer.js";
import {Relay, type Cluster, type RelayBot} from "../../relay.js";
import {controllerConfig, startController} from "../controller.js";
import {mockLogger} from "../logger.js";

const key = "demo.report";
const example = {item: "Iron ore", count: 4};
const report = {name: "report", label: "Report", description: "Cargo", message: "{count} {item}", sample: example};
const source = {id: 1, status: "running", config: {get: () => false}} as unknown as Parameters<Emit>[0];

async function load(overrides: PluginTemplates = {}, event: object = report) {
	const plugin = {name: "demo", controllerEntrypoint: "controller"};
	const instance = {id: 1, running: true, name: "Nauvis", channel: null};
	const logger = mockLogger();
	const sent: string[] = [];
	const bot = {send: async (_: string, text: string) => { sent.push(text); return {sent: 1}; }};
	const cluster = {
		config: () => ({
			template: "[{instance_name}] {content}", pluginNotices: {[key]: {enabled: true, maintenance: false}},
			defaultChannel: "111111111111111111",
		}),
		instances: () => [instance],
		emoji: () => ({name: "ore", id: "222222222222222222"}),
	};
	const relay = new Relay(bot as unknown as RelayBot, cluster as unknown as Cluster, logger);
	let emit!: Emit;
	const provider = {
		events: [event],
		subscribe: (send: Emit) => { emit = send; return () => {}; },
	};
	const context = {
		controller: {
			config: {get: () => true}, pluginInfos: [plugin], loadedPlugins: new Set([plugin]),
			instances: new Map([[1, source]]),
		},
		plugins: {checkEnabled: () => true, waitFor: async () => ({chatRelayV1: provider})}, logger,
	} as unknown as ControllerPluginContext;
	const list = discoverNotices(context, (_source, eventKey, message, active) => (
		relay.pluginNotice(instance, eventKey, message, active)
	), new AbortController().signal, () => overrides);
	const previews = await list();
	const send = (payload: unknown = example) => emit(source, "report", payload, {item: {category: "item", id: "ore"}});
	return {list, sent, send, previews};
}

describe("Plugin templates", () => {
	it("keeps the original provider preview and delivered icon when no override exists", async () => {
		const {sent, send, previews} = await load();
		expect(previews).toEqual([{owner: "demo", key, label: "Report", description: "Cargo", sample: "4 Iron ore"}]);
		expect(sent).toEqual([]);
		await send();
		expect(sent).toEqual(["[Nauvis] 4 <:ore:222222222222222222> Iron ore"]);
	});

	it("exposes declared sample fields only on the separate editor request", async () => {
		const {list, send, sent} = await load();
		expect(PluginTemplatesRequest.permission).toBe("core.controller.get_config");
		const rows = await list.templates();
		expect(matches(PluginTemplatesRequest.Response.jsonSchema, await list.offers())).toBe(true);
		expect(rows[0].fields).toEqual(example);
		expect(sent).toEqual([]);
		await send({item: "Copper", count: 30});
		expect((await list.templates())[0].fields).toEqual(example);
		const {call, hooks} = await startController();
		expect(await call(new PluginTemplatesRequest())).toEqual({events: [], variables: []});
		await hooks.shutdown.invoke();
	});

	it("retains the mode, verifies icons at delivery and uses the same field names as the preview", async () => {
		const schema = pluginSchema(example);
		const override = encodeOverride("Cargo {plugin.item} × {plugin.count}", true);
		const config = controllerConfig({[PLUGIN_TEMPLATES]: JSON.stringify({[key]: {schema, override}})});
		const overrides = pluginTemplates(JSON.parse(JSON.stringify(config.toJSON()))[PLUGIN_TEMPLATES]);
		const {list, send, sent} = await load(overrides);
		const [preview] = await list.templates();
		const format = MessageTemplate.forPlugin("[{instance_name}] {content}", override, {
			values: pluginValues(preview.fields),
		});
		expect(format.render("Nauvis", preview.sample, 123)).toBe("[Nauvis] Cargo Iron ore × 4");
		await send();
		overrides[key] = {schema, override: encodeOverride("Only {plugin.count}", false)};
		await send({item: "Copper", count: 8});
		delete overrides[key];
		await send();
		expect(sent).toEqual([
			"[Nauvis] Cargo <:ore:222222222222222222> Iron ore × 4",
			"Only 8",
			"[Nauvis] 4 <:ore:222222222222222222> Iron ore",
		]);
	});

	it("shows a plugin value as typed inside a code span, without its icon or an early end", () => {
		const render = (text: string, label: string, icon?: string) => (
			MessageTemplate.forPlugin("{content}", text, {values: {"plugin.item": {label, icon}}}).render("Hub", "", 0)
		);
		expect(render("`{plugin.item}` {plugin.item}", "iron_plate [v2]", "<:ore:2>"))
			.toBe("`iron_plate [v2]` <:ore:2> iron\\_plate \\[v2\\]");
		expect(render("`{plugin.item}`", "a`b *c*")).toBe("`ab *c*`");
		expect(render("\\`{plugin.item} `x`", "*b*")).toBe("\\`\\*b\\* `x`");
	});

	it("keeps verified artwork inside wrapped original content", async () => {
		const {send, sent} = await load({
			[key]: {schema: pluginSchema(example), override: encodeOverride("Sent {content}", true)},
		});
		await send();
		expect(sent).toEqual(["[Nauvis] Sent 4 <:ore:222222222222222222> Iron ore"]);
	});

	it("uses the provider default after a field changes name or type, and never deletes the saved row", async () => {
		const saved = {schema: pluginSchema({count: 1, item: 2}), override: "{plugin.count}"};
		const rows = {[key]: saved};
		const {send, sent} = await load(rows);
		expect(pluginSchema({count: 44, item: "Other"})).toBe(pluginSchema(example));
		await send();
		saved.schema = pluginSchema({count: 1, tier: "Normal"});
		await send();
		expect(sent).toEqual(Array(2).fill("[Nauvis] 4 <:ore:222222222222222222> Iron ore"));
		expect(rows[key].override).toBe("{plugin.count}");
	});

	it("does not evaluate player-like fields twice or let a provider inject markup or expose file paths", async () => {
		const override = encodeOverride("{plugin.item} / {plugin.count}", true);
		const {send, sent} = await load({[key]: {schema: pluginSchema(example), override}});
		await send({item: "secret/map", count: 4});
		await send({item: "https://example.invalid", count: 4});
		await send({item: "{instance_name} *@everyone*", count: 4});
		expect(sent).toEqual(["[Nauvis] <:ore:222222222222222222> {instance\\_name} \\*@\u200beveryone\\* / 4"]);
	});

	it("supports fixed wording for events without fields and refuses undeclared payloads", async () => {
		const rows = {[key]: {schema: pluginSchema({}), override: "Map ready"}};
		const {send, sent} = await load(rows, {...report, sample: {}, message: "Export done"});
		await send({path: "map"});
		await send({});
		expect(sent).toEqual(["Map ready"]);
	});

	it("preserves two disjoint provider edits, rejects stale edits and allows clearing the last row", async () => {
		const {controller, call, hooks} = await startController();
		const shared = controller.config.get(TEMPLATE);
		const apply = (next: PluginTemplates, previous: string | null = null) => call(new TemplateSaveRequest(
			{[PLUGIN_TEMPLATES]: Object.keys(next).length ? JSON.stringify(next) : ""},
			{[TEMPLATE]: shared, [PLUGIN_TEMPLATES]: previous},
		));
		const a = {[key]: {schema: pluginSchema(example), override: "{plugin.count}"}};
		const b = {"optional.done": {schema: "", override: "Done!"}};
		await apply(a);
		const latest = await apply(b);
		expect(pluginTemplates(latest)).toEqual({...a, ...b});
		await expect(apply({[key]: {...a[key], override: "{plugin.item}"}})).rejects.toThrow(/changed/i);
		expect(controller.config.get(PLUGIN_TEMPLATES)).toBe(latest);
		expect(await apply({}, latest)).toBeNull();
		expect(controller.config.get(PLUGIN_TEMPLATES)).toBeNull();
		await hooks.shutdown.invoke();
	});

	it("round trips wrapped wording in a version 2 seed when the provider is not installed", () => {
		const row = {[key]: {schema: pluginSchema(example), override: encodeOverride("{plugin.count}", true)}};
		const config = controllerConfig({[PLUGIN_TEMPLATES]: JSON.stringify(row)});
		const controller = exportSettings(null, config.toJSON());
		expect(seedVersion(controller)).toBe(2);
		const restored = parseSeed(JSON.parse(JSON.stringify({version: 2, controller})), []);
		const edit = restored.find(item => item.field === PLUGIN_TEMPLATES);
		expect(pluginTemplates(edit?.value)).toEqual(row);
	});

	it("accepts 200 characters per layer, preserves incomplete drafts and rejects malformed storage", () => {
		const schema = pluginSchema(example);
		const override = encodeOverride(`${"x".repeat(191)}{content}`, true);
		const good = {[key]: {schema, override}};
		expect(pluginTemplates(JSON.stringify(good))).toEqual(good);
		expect(validatePluginTemplate("text", example)).toBeTruthy();
		expect(validatePluginTemplate("{plugin.other}", example)).toBeTruthy();
		const partial = {...good, "demo.extra": {schema, override: "typing"}};
		expect(storedTemplates(JSON.stringify(partial), true)).toEqual(partial);
		const full = Object.fromEntries(Array.from({length: 256}, (_, i) => [`old.report_${i}`, good[key]]));
		const over = {...full, ...good};
		expect(storedTemplates(over, true)).toEqual(over);
		expect(() => pluginTemplates(over)).toThrow("256");
		expect(() => pluginTemplates(partial)).toThrow();
		expect(storedTemplates(partial)).toEqual(good);
		for (const raw of [
			{[key]: {schema, override: `${override}x`}}, {[key]: {schema, override: ""}},
			{other: {schema, override}}, {[key]: {schema: "item:object", override}}, "invalid",
			{[key]: {schema, override, path: "private"}}, {"demo.core": {schema, override}},
		]) {
			expect(() => pluginTemplates(raw)).toThrow();
			expect(storedTemplates(raw)).toEqual({});
		}
	});
});
