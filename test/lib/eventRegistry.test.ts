import {describe, expect, it, vi} from "vitest";
import {createCatalog} from "../../lib/events/catalog.js";
import {join} from "../../lib/events/join.js";
import {providerSpec} from "../../lib/events/provider.js";
import {EventRegistry} from "../../lib/events/registry.js";
import type {BuiltinData} from "../../lib/events/builtin.js";
import {MessageTemplate} from "../../lib/messages.js";
import {discoverNotices, type Emit} from "../../lib/pluginEvents.js";
import type {Send} from "../../lib/pluginApi.js";
import {encodeOverride} from "../../lib/templateMode.js";
import {controllerContext, runningInstance} from "../fakes.js";
import {mockLogger} from "../logger.js";
import {instance, setup} from "../relay/setup.js";
import {expectedEvents} from "../characterization/expectedEvents.js";

describe("event registration", () => {
	it("projects frozen data, including independent sample strings for every built-in", () => {
		const {registry} = createCatalog();
		expect(registry.list().map(row => row.id)).toEqual(expectedEvents.map(event => event.kind));
		for (const {kind, placeholders, examples, body} of expectedEvents) {
			const row = registry.describe(kind)!;
			expect(JSON.parse(JSON.stringify(row))).toStrictEqual(row);
			expect(row.template).toBe(body);
			expect(row.sample).toBeTruthy();
			expect(Object.keys(row.fields)).toEqual(placeholders);
			for (const [key, field] of Object.entries(row.fields)) {
				expect(Object.isFrozen(field)).toBe(true);
				expect(field).not.toHaveProperty("read");
				expect(typeof field.example).toBe("string");
				if (key in examples) { expect(field.example).toBe(Reflect.get(examples, key)); }
			}
		}
	});

	it("rejects invalid registrations atomically and releases the key only once", () => {
		const registry = new EventRegistry();
		const register = (spec: Parameters<typeof registry.register<BuiltinData>>[0]) => registry.register(spec);
		expect(() => register({...join, template: "{user} {typo}"})).toThrow();
		expect(() => register({...join, template: "{user} {typo.name}"})).toThrow(/typo.name/);
		expect(() => register({...join, example: {...join.example, data: {}}})).toThrow();
		expect(registry.list()).toEqual([]);
		const old = register(join);
		expect(() => register(join)).toThrow();
		expect(() => register({...join, id: "DUPLICATE"})).toThrow();
		old.dispose();
		const current = register(join);
		old.dispose();
		expect(registry.describe(join.id)).toBe(current.descriptor);
		expect(() => old.begin({...join.example, seconds: 0, mode: "delivery"})).toThrow();
	});

	it("rejects unusable defaults and undeclared alternatives before claiming the settings key", () => {
		const registry = new EventRegistry();
		for (const template of ["  ", "Joined {instance_name}"]) {
			expect(() => registry.register<BuiltinData>({...join, template})).toThrow("Invalid default: JOIN");
		}
		expect(() => registry.register<BuiltinData>({
			...join, requirement: {rule: "one-of", names: ["user", "typo"]},
		})).toThrow("Unknown requirement: typo");
		expect(registry.register<BuiltinData>(join).descriptor.id).toBe("JOIN");
	});

	it("does not treat a picker hint as a working sample message", () => {
		const registry = new EventRegistry();
		expect(() => registry.register<BuiltinData>({
			...join, template: "Welcome {user}", original: undefined,
			variables: {user: {...join.variables.user, example: "Ada"}},
			example: {...join.example, data: {}},
		})).toThrow("Invalid example: JOIN");
		expect(registry.describe("JOIN")).toBeUndefined();
	});

	it("refreshes existing handles on provider load and unload without ever reading live data in previews", () => {
		const catalog = createCatalog();
		const format = MessageTemplate.forEvent("JOIN", "{server_list.name}: {content}",
			encodeOverride("{server_list.name} {server_list.name} {content}", true), {instance: {catalog, id: 1}});
		const render = () => format.render("Hub", "original", 0);
		expect(render()).toBe(":   original");
		let reads = 0;
		const remove = catalog.registry.registerServerVariables("server_list", {
			name: {
				kind: "pluginLabel", description: "Name", example: "Sample", missing: "blank",
				read: () => { reads += 1; return {label: String(reads)}; },
			},
		});
		const registered = catalog.registry.register<BuiltinData>({
			...join, id: "SERVER_JOIN", binding: {...join.binding, suffix: "server_join"},
			template: "{user} joined {server_list.name}",
		});
		expect(registered.descriptor.id).toBe("SERVER_JOIN");
		const preview = MessageTemplate.forEvent("JOIN", "{server_list.name} {content}", null, {
			instance: {catalog, id: 1}, mode: "preview",
		});
		expect(preview.render("Hub", "original", 0)).toBe("Sample original");
		expect(render()).toBe("1: 1 1 original");
		expect(render()).toBe("2: 2 2 original");
		remove();
		expect(render()).toBe(":   original");
		expect(reads).toBe(2);
		catalog.registry.registerServerVariables("server_list", {
			name: {kind: "pluginLabel", description: "Name", missing: "blank", read: () => ({label: "New"})},
		});
		remove();
		expect(render()).toBe("New: New New original");
	});
});

function discoverStats(chatRelay: unknown) {
	const plugin = {name: "stats", controllerEntrypoint: "controller"};
	const logger = mockLogger();
	const warn = vi.spyOn(logger, "warn");
	const stop = new AbortController();
	const notices = discoverNotices(controllerContext({
		controller: {pluginInfos: [plugin], loadedPlugins: new Set([plugin]), config: {get: () => true}},
		plugins: {checkEnabled: () => true, waitFor: async () => ({chatRelay})}, logger,
	}), async () => {}, stop.signal);
	// The controller can still register other definitions while waiting for the plugin.
	return {notices, catalog: notices.catalog, stop, warn};
}

it("names the conflicting event and rolls back only the new registrations", async () => {
	const first = vi.fn();
	const second = vi.fn();
	const {notices, catalog, stop, warn} = discoverStats({events: {
		goal: {subscribe: () => first, template: "Goal!"},
		score: {subscribe: () => second, template: "New score"},
	}});
	const original = catalog.registry.register(providerSpec({
		owner: "stats", key: "stats.score", label: "Score", description: "Team score", fields: {},
	}, "Existing score"));
	catalog.providers.set("stats.score", original);
	await notices.ready;
	expect(catalog.registry.describe("stats.goal")).toBeUndefined();
	expect(catalog.providers.has("stats.goal")).toBe(false);
	expect(catalog.registry.describe("stats.score")?.sample).toBe("Existing score");
	expect(catalog.providers.get("stats.score")).toBe(original);
	stop.abort();
	expect(first).toHaveBeenCalledOnce();
	expect(second).toHaveBeenCalledOnce();
	expect(warn).toHaveBeenCalledExactlyOnceWith("[Chat Relay] stats: could not register event stats.score.");
});

it("rolls back a subscribed event when a server variable collides, even if cleanup rejects", async () => {
	const cleanup = vi.fn(async () => { throw new Error("private"); });
	const {notices, catalog, stop, warn} = discoverStats({
		events: {score: {subscribe: () => cleanup, template: "Goal!"}},
		serverVariables: {name: () => "Replacement"},
	});
	catalog.registry.registerServerVariables("stats", {
		name: {kind: "pluginLabel", description: "Name", missing: "blank", read: () => ({label: "Original"})},
	});
	expect(await notices.offers()).toEqual({events: [], variables: []});
	expect(catalog.registry.describe("stats.score")).toBeUndefined();
	expect(catalog.providers.has("stats.score")).toBe(false);
	const format = MessageTemplate.forEvent("JOIN", "{stats.name} {content}", null, {instance: {catalog, id: 1}});
	expect(format.render("Hub", "hello", 0)).toBe("Original hello");
	stop.abort();
	expect(cleanup).toHaveBeenCalledOnce();
	expect(warn).toHaveBeenCalledExactlyOnceWith("[Chat Relay] stats: could not register server variables.");
});

it("shares the controller registry, rendering and disposal across built-ins and both plugin forms", async () => {
	const source = runningInstance();
	const stop = new AbortController();
	const cleanup = vi.fn();
	let sendLegacy!: Emit;
	const legacy = vi.fn((send: Emit) => { sendLegacy = send; return cleanup; });
	const name = vi.fn(() => "A_b");
	let score!: Send<{player: string, built: number, removed: number}>;
	let arrival!: Send<{ship: string, from: string}>;
	const plugins = {
		stats: {chatRelay: {events: {score: {
			subscribe(send: typeof score) { score = send; return cleanup; },
			template: "{player} scored {score}", example: {player: "Ada", built: 3, removed: 2},
			variables: {score: ({built, removed}: {built: number, removed: number}) => built - removed},
			defaults: {enabled: true, channel: "maintenance"},
		}}}},
		ships: {
			chatRelay: {events: {arrived: {
				subscribe(send: typeof arrival) { arrival = send; return cleanup; },
				template: "`{ship}` from {from}", example: {ship: "Odyssey", from: "Gleba"},
			}}},
			chatRelayV1: {events: [], subscribe: legacy},
		},
		old: {chatRelayV1: {
			events: [{name: "sent", label: "Send", description: "Count", message: "Sent {count}", sample: {count: 0}}],
			subscribe: legacy,
		}},
		server_list: {chatRelay: {serverVariables: {name}}},
	};
	const infos = Object.keys(plugins).map(owner => ({name: owner, controllerEntrypoint: "controller"}));
	const game = instance(1, "Hub");
	const on = {enabled: true, maintenance: false};
	const {relay, bot} = setup([game], {
		template: "{server_list.name}/{server_list.name} {content}",
		pluginNotices: {"stats.score": on, "ships.arrived": on, "old.sent": on},
	});
	const deliveries: Promise<void>[] = [];
	const notices = discoverNotices(controllerContext({
		controller: {
			pluginInfos: infos, loadedPlugins: new Set(infos), config: {get: () => true},
			instances: new Map([[1, source]]),
		},
		plugins: {checkEnabled: () => true, waitFor: async (key: keyof typeof plugins) => plugins[key]},
		logger: mockLogger(),
	}), (_instance, key, message, active) => {
		const delivery = relay.pluginNotice(game, key, message, active);
		deliveries.push(delivery);
		return delivery;
	}, stop.signal);
	await notices.ready;
	const {catalog} = notices;
	Object.assign(game, {details: {catalog, id: source.id}});
	expect(catalog.registry.list()).toHaveLength(16);
	expect(catalog.registry.describe("stats.score")?.sample).toBe("Ada scored 1");
	expect(catalog.registry.describe("old.sent")?.fields["plugin.count"].example).toBe("0");
	expect((await notices.templates()).find(row => row.key === "old.sent")?.fields.count).toBe(0);
	expect(notices.defaults()["stats.score"]).toEqual({enabled: true, maintenance: true});
	expect(legacy).toHaveBeenCalledOnce();
	expect(name).not.toHaveBeenCalled();
	await relay.chat(game, 0, "joined", "JOIN");
	score(source, {player: "B_ob", built: 1200, removed: 1});
	await Promise.all(deliveries);
	arrival(source, {ship: "A_`1", from: "Gleba"});
	await Promise.all(deliveries);
	await sendLegacy(source, "sent", {count: 1250});
	expect(bot.sent.map(row => row.message)).toEqual([
		"A\\_b/A\\_b joined", "A\\_b/A\\_b B\\_ob scored 1,199", "A\\_b/A\\_b `A_1` from Gleba",
		"A\\_b/A\\_b Sent 1250",
	]);
	expect(name).toHaveBeenCalledTimes(4);
	expect(name).toHaveBeenCalledWith(source);
	stop.abort();
	expect(cleanup).toHaveBeenCalledTimes(3);
	expect(catalog.registry.list()).toHaveLength(13);
	expect(catalog.providers.size).toBe(0);
	await sendLegacy(source, "sent", {count: 30});
	score(source, {player: "Ada", built: 1, removed: 0});
	await Promise.all(deliveries);
	expect(bot.sent).toHaveLength(4);
	await relay.chat(game, 0, "left", "LEAVE");
	expect(bot.sent.at(-1)?.message).toBe("/ left");
});
