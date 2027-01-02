import {describe, expect, vi} from "vitest";
import {PluginNoticesRequest} from "../../index.js";
import {it as base} from "../controllerFixtures.js";
import {demoPlugin} from "../demoPlugin.js";

// What happens today to the messages of other plugins, seen from such a plugin and from Discord. discoverNotices in
// lib/pluginEvents.ts can be split without a change here. How many messages a plugin may send is promised in
// test/pluginLimits.test.ts.

/** Starts the controller with a plugin named demo. `posted` returns what is posted for the events sent in it. */
const it = base.extend("startWith", ({start, bot}) => async (demo: unknown) => {
	const {controller, call, logged, stop} = await start({
		"chat_relay.plugin_notifications": {"demo.found": {enabled: true, maintenance: false}},
	}, {others: {demo}});
	const posted = async (emit: () => void) => {
		bot.send.mockClear();
		emit();
		await vi.advanceTimersByTimeAsync(0);
		return bot.send.mock.calls.map(([, text]) => text);
	};
	const aboutDemo = () => logged().filter(text => String(text).includes("demo"));
	return {posted, server: controller.instances.get(1), aboutDemo, call, stop};
});

describe("A message of another plugin", () => {
	it("is dropped with a warning when the plugin has sent five at once", async ({startWith}) => {
		const {others, send} = demoPlugin();
		const {posted, server, aboutDemo} = await startWith(others.demo);
		expect(await posted(() => { for (let i = 0; i < 6; i++) { send(server); } })).toHaveLength(5);
		expect(aboutDemo()).toEqual([expect.stringContaining("demo: it sends events too fast")]);
	});

	it("is dropped with a warning when its text is over 512 characters, in the first form", async ({startWith}) => {
		let emit!: (instance: unknown, name: string, data: unknown) => void;
		const {posted, server, aboutDemo} = await startWith({chatRelayV1: {
			events: [{
				name: "found", label: "Found", description: "Something was found.",
				message: "{a}{a}{a}{a}{a}{b}", sample: {a: "x", b: "x"},
			}],
			subscribe(given: typeof emit) { emit = given; return () => {}; },
		}});
		const send = (length: number) => posted(() => {
			emit(server, "found", {a: "a".repeat(100), b: "b".repeat(length)});
		});
		expect(await send(12)).toEqual(["a".repeat(500) + "b".repeat(12)]);
		expect(await send(13)).toEqual([]);
		expect(aboutDemo()).toEqual([expect.stringMatching(/demo: found was not posted.*over 512 characters/)]);
	});
});

describe("A plugin that is still loading when the controller shuts down", () => {
	it("is never asked for its events, and nothing is logged about it", async ({startWith}) => {
		const loading = Promise.withResolvers<unknown>();
		const {stop, call, aboutDemo} = await startWith(loading.promise);
		const subscribe = vi.fn();
		await stop();
		loading.resolve(demoPlugin({subscribe}).others.demo);
		// This list is answered once every plugin has been read.
		expect(await call(new PluginNoticesRequest())).toEqual([]);
		expect(subscribe).not.toHaveBeenCalled();
		expect(aboutDemo()).toEqual([]);
	});
});
