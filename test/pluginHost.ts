import type {ControllerPluginContext} from "@clusterio/controller";
import {Check as matches} from "@sinclair/typebox/value";
import {expect, vi} from "vitest";
import {PluginNoticesRequest, PluginTemplatesRequest} from "../lib/notices.js";
import {discoverNotices} from "../lib/pluginEvents.js";
import type {Send} from "../lib/pluginApi.js";
import type {PluginTemplates} from "../lib/pluginTemplates.js";
import {Relay, type Cluster, type RelayBot} from "../relay.js";
import {mockLogger} from "./logger.js";

/** Load one other plugin, named demo, against the real relay. Only Discord is replaced. */
export async function load(
	api: (send: {current?: Send<unknown>}) => unknown,
	overrides: PluginTemplates = {}, instances?: Map<number, unknown>,
	isOn?: (key: string) => boolean, owner = "demo",
) {
	const sent: string[] = [];
	const ref: {current?: Send<unknown>} = {};
	const plugin = {name: owner, controllerEntrypoint: "controller"};
	const source = {id: 1, status: "running", config: {get: () => false}} as unknown as Parameters<Send<unknown>>[0];
	const instance = {id: 1, running: true, name: "Nauvis", channel: null, details: {version: "2.1.0"}};
	const logger = mockLogger();
	const warn = vi.spyOn(logger, "warn");
	const bot = {send: async (_: string, line: string) => { sent.push(line); return {sent: 1}; }};
	const on = {enabled: true, maintenance: false};
	const cluster = {
		config: () => ({
			template: "[{instance_name}] {content}", defaultChannel: "111111111111111111",
			pluginNotices: {"demo.session_ended": on, "demo.other": on},
		}),
		instances: () => [instance],
		emoji: (_id: number, _category: string, name: string) => (
			name === "iron-plate" ? {id: "222222222222222222", name: "iron_plate"} : undefined
		),
	};
	const relay = new Relay(bot as unknown as RelayBot, cluster as unknown as Cluster, logger);
	const stop = new AbortController();
	const loadedPlugins = new Set<typeof plugin>();
	const context = {
		controller: {
			config: {get: () => true}, pluginInfos: [plugin], loadedPlugins,
			instances: instances ?? new Map([[1, source]]),
		},
		plugins: {checkEnabled: () => true, waitFor: async () => api(ref)}, logger,
	} as unknown as ControllerPluginContext;
	const list = discoverNotices(context, (_source, key, message, active) => (
		relay.pluginNotice(instance, key, message, active)
	), stop.signal, () => overrides, isOn);
	await list.ready;
	// Clusterio marks plugins as loaded only when all of them are.
	loadedPlugins.add(plugin);
	const rows = await list.templates();
	// Clusterio refuses the whole list when one row is over a limit.
	expect(matches(PluginTemplatesRequest.Response.jsonSchema, await list.offers())).toBe(true);
	expect(matches(PluginNoticesRequest.Response.jsonSchema, await list())).toBe(true);
	const send = async (data?: unknown) => {
		expect(ref.current?.(source, data)).toBeUndefined();
		await new Promise(resolve => setImmediate(resolve));
	};
	return {rows, sent, send, stop, warnings: () => warn.mock.calls.map(call => String(call[0]))};
}
