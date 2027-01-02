import {vi} from "vitest";
import {PluginNoticesRequest, PluginTemplatesRequest} from "../lib/notices.js";
import {discoverNotices} from "../lib/pluginEvents.js";
import type {Send} from "../lib/pluginApi.js";
import type {PluginTemplates} from "../lib/pluginTemplates.js";
import {controllerContext, overLink, postingRelay, runningInstance} from "./fakes.js";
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
	const source = runningInstance();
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
	const relay = postingRelay(bot, cluster, logger);
	const stop = new AbortController();
	const loadedPlugins = new Set<typeof plugin>();
	const context = controllerContext({
		controller: {
			config: {get: () => true}, pluginInfos: [plugin], loadedPlugins,
			instances: instances ?? new Map([[1, source]]),
		},
		plugins: {checkEnabled: () => true, waitFor: async () => api(ref)}, logger,
	});
	const deliveries: Promise<void>[] = [];
	const list = discoverNotices(context, (_source, key, message, active) => {
		const delivery = relay.pluginNotice(instance, key, message, active);
		deliveries.push(delivery);
		return delivery;
	}, stop.signal, () => overrides, isOn);
	/** An event is taken or refused while it is sent, so afterwards only the accepted ones are still on their way. */
	const delivered = async () => { await Promise.all(deliveries); };
	await list.ready;
	// Clusterio marks plugins as loaded only when all of them are.
	loadedPlugins.add(plugin);
	const rows = await list.templates();
	// Both lists have to reach the dashboard. One row over a limit would cost all of them.
	overLink(PluginTemplatesRequest, await list.offers());
	overLink(PluginNoticesRequest, await list());
	const send = async (data?: unknown) => {
		ref.current?.(source, data);
		await delivered();
	};
	return {rows, sent, send, delivered, stop, warnings: () => warn.mock.calls.map(call => String(call[0]))};
}
