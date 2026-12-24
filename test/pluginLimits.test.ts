import {describe, expect, it, vi} from "vitest";
import {PluginTemplatesRequest} from "../lib/notices.js";
import {discoverNotices} from "../lib/pluginEvents.js";
import {isolated, setup} from "./controllerSetup.js";
import {controllerContext, pluginInfo} from "./fakes.js";

/* What the plugins on one controller share. A plugin of one author cannot use it up for the others. */

isolated();

type SendEvent = (instance: unknown) => void;

/** A plugin that turns on these events, and the function that sends each of them. */
function plugin(names: string[]) {
	const send: Record<string, SendEvent> = {};
	const events = Object.fromEntries(names.map(name => [name, {
		subscribe: (given: SendEvent) => { send[name] = given; }, template: `Sent ${name}`, defaults: {enabled: true},
	}]));
	return {send, offer: {chatRelay: {events}}};
}

describe("The events of all plugins together", () => {
	it("are at most 256, and the log names the plugin that no longer fits", async () => {
		const names = Array.from({length: 32}, (_, i) => `event_${i}`);
		const makers = Array.from({length: 8}, (_, i) => [`maker_${i}`, plugin(names)] as const);
		const last = plugin(["late"]);
		const {call, bot, logger, controller} = await setup({}, undefined, undefined, {
			...Object.fromEntries(makers.map(([name, {offer}]) => [name, offer])), one_too_many: last.offer,
		});

		const {events} = await call(new PluginTemplatesRequest());
		expect(events).toHaveLength(256);
		expect(new Set(events.map(({owner}) => owner))).toEqual(new Set(makers.map(([name]) => name)));
		expect(logger.warn.mock.calls.flat().filter(text => text.includes("one_too_many"))).toEqual([
			"[Chat Relay] one_too_many: there is no room for its events, because all plugins share 256.",
		]);

		last.send.late?.(controller.instances.get(1));
		makers[7][1].send.event_31(controller.instances.get(1));
		await vi.advanceTimersByTimeAsync(10);
		expect(bot.send.mock.calls.map(([, text]) => text)).toEqual(["Sent event_31"]);
	});

	// Clusterio lists plugins by name, so this needs the context of a controller that would not.
	it("belong to one plugin per name, and the log says when a second one has the same name", async () => {
		const twice = [1, 2].map(() => pluginInfo({name: "maker", controllerEntrypoint: "controller"}));
		const subscribe = vi.fn();
		const warn = vi.fn();
		const list = discoverNotices(controllerContext({
			controller: {
				pluginInfos: twice, loadedPlugins: new Set(twice), instances: new Map(), config: {get: () => true},
			},
			plugins: {
				checkEnabled: () => true,
				waitFor: async () => ({chatRelay: {events: {found: {subscribe, template: "Found it"}}}}),
			},
			logger: {warn},
		}), async () => {}, new AbortController().signal);

		expect((await list()).map(({key}) => key)).toEqual(["maker.found"]);
		expect(subscribe).toHaveBeenCalledOnce();
		expect(warn.mock.calls).toEqual([["[Chat Relay] maker: another plugin has the same name."]]);
	});
});

describe("The messages of a plugin", () => {
	it("are posted five at once and then one a second, over all its events and apart from other plugins", async () => {
		const [busy, calm] = [plugin(["one", "two"]), plugin(["quiet"])];
		const {bot, controller} = await setup({}, undefined, undefined, {busy: busy.offer, calm: calm.offer});
		const posted = async (...sends: SendEvent[]) => {
			bot.send.mockClear();
			for (const send of sends) { send(controller.instances.get(1)); }
			await vi.advanceTimersByTimeAsync(0);
			return bot.send.mock.calls.map(([, text]) => text);
		};
		const {one, two} = busy.send;

		expect(await posted(one, two, one, two, one, two, one)).toEqual([
			"Sent one", "Sent two", "Sent one", "Sent two", "Sent one",
		]);
		expect(await posted(two, calm.send.quiet)).toEqual(["Sent quiet"]);
		await vi.advanceTimersByTimeAsync(1000);
		expect(await posted(two, one)).toEqual(["Sent two"]);
	});
});
