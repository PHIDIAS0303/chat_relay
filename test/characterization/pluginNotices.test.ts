import {describe, expect, it, vi} from "vitest";
import {isolated, setup} from "../controllerSetup.js";

// What happens today to the messages of other plugins, seen from such a plugin and from Discord. discoverNotices in
// lib/pluginEvents.ts can be split without a change here. How many messages a plugin may send is promised in
// test/pluginLimits.test.ts.

isolated();

type SendEvent = (instance: unknown, data?: unknown) => void;

/** The controller with a plugin named demo. `send` gives it an event from server 1, and returns what is posted. */
async function start(demo: unknown) {
	const {bot, controller, logged, hooks} = await setup({
		"chat_relay.plugin_notifications": {"demo.found": {enabled: true, maintenance: false}},
	}, undefined, undefined, {demo});
	const posted = async (emit: () => void) => {
		bot.send.mockClear();
		emit();
		await vi.advanceTimersByTimeAsync(0);
		return bot.send.mock.calls.map(([, text]) => text);
	};
	const aboutDemo = () => logged().filter(text => String(text).includes("demo"));
	return {posted, server: controller.instances.get(1), aboutDemo, hooks};
}

describe("A message of another plugin", () => {
	// Recorded, not promised: the author learns nothing about the dropped messages.
	it("is dropped without a log line when the plugin has sent five at once", async () => {
		let send!: SendEvent;
		const {posted, server, aboutDemo} = await start({chatRelay: {events: {found: {
			subscribe: (given: SendEvent) => { send = given; }, template: "Found it",
		}}}});
		expect(await posted(() => { for (let i = 0; i < 6; i++) { send(server); } })).toHaveLength(5);
		expect(aboutDemo()).toEqual([]);
	});

	// Recorded, not promised: the author learns nothing about the dropped message.
	it("is dropped without a log line when its text is over 512 characters, in the first form", async () => {
		let emit!: (instance: unknown, name: string, data: unknown) => void;
		const {posted, server, aboutDemo} = await start({chatRelayV1: {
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
		expect(aboutDemo()).toEqual([]);
	});
});

describe("A plugin that is still loading when the controller shuts down", () => {
	it("is never asked for its events, and nothing is logged about it", async () => {
		const loading = Promise.withResolvers<unknown>();
		const {hooks, aboutDemo} = await start(loading.promise);
		const subscribe = vi.fn();
		await hooks.shutdown.invoke();
		loading.resolve({chatRelay: {events: {found: {subscribe, template: "Found it"}}}});
		await new Promise(resolve => setImmediate(resolve));
		expect(subscribe).not.toHaveBeenCalled();
		expect(aboutDemo()).toEqual([]);
	});
});
