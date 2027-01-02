import {describe, expect, it, onTestFinished, vi} from "vitest";
import {connect} from "../contract.js";
import type {Send} from "../lib/pluginApi.js";
import currentForm from "./compat/chatRelay.mjs";
import {runningInstance} from "./fakes.js";
import {load} from "./pluginHost.js";

/* Both phases of the contract in docs/plugin-notifications.md. Each example goes through the real relay and the kit. */

type Instance = Parameters<Send<unknown>>[0];
type Act = (send: Send<unknown>, server: Instance) => unknown;
let copy: () => void;

/** An event that is right, with `changes` made to it. */
const one = (changes: object = {}) => (subscribe: unknown) => (
	{events: {session_ended: {subscribe, template: "Session ended", ...changes}}}
);

/** The same plugin through both. `act` is what it does once it has registered. */
async function both(offer: (subscribe: unknown) => unknown, act?: Act) {
	const run = () => {
		const seen: {send?: Send<unknown>, results: unknown[]} = {results: []};
		const subscribe = vi.fn((send: Send<unknown>) => { seen.send = send; });
		return {
			subscribe, seen, plugin: {chatRelay: offer(subscribe)},
			act: (server: Instance) => { if (act && seen.send) { seen.results.push(act(seen.send, server)); } },
		};
	};
	const real = run();
	const server = runningInstance();
	const host = await load(() => real.plugin, {}, new Map([[1, server]]));
	real.act(server);
	await host.delivered();
	const tested = run();
	const kit = connect("demo", tested.plugin);
	tested.act(server);
	const logged = host.warnings().map(line => /^\[Chat Relay\] demo: (.*)\.$/s.exec(line)?.[1] ?? line);
	// The two must never disagree. Everything below can then look at one of them.
	expect(kit.events).toEqual(host.rows.map(row => row.key.replace("demo.", "")));
	expect(kit.problems).toEqual(logged);
	expect(kit.calls).toHaveLength(host.sent.length);
	expect(tested.subscribe.mock.calls).toHaveLength(real.subscribe.mock.calls.length);
	expect(tested.seen.results).toEqual(real.seen.results);
	const subscriptions = real.subscribe.mock.calls.length;
	return {...kit, sent: host.sent, results: real.seen.results, subscriptions, server};
}

describe("Registering an event", () => {
	it("lists a valid one and subscribes once", async () => {
		const {events, problems, calls, subscriptions} = await both(one());
		expect({events, problems, calls, subscriptions}).toEqual({
			events: ["session_ended"], problems: [], calls: [], subscriptions: 1,
		});
	});

	it.each([
		["no subscribe", one({subscribe: undefined}), "session_ended needs a subscribe function"],
		["no template", one({template: undefined}), "session_ended needs a template"],
		["a bad variable name", one({template: "{Bad Name}"}),
			"session_ended uses {Bad Name} in its template, which cannot be a variable"],
		["a bad event name", (subscribe: unknown) => ({events: {"Session-Ended": {subscribe, template: "Ended"}}}),
			"an event name is reserved or not lower_snake_case"],
		["events misspelled", (subscribe: unknown) => ({event: one()(subscribe).events}),
			"chatRelay offers no events or server variables"],
		["an empty offer", () => ({}), "chatRelay offers no events or server variables"],
		["no object", () => null, "chatRelay must be an object with events"],
		["an offer that cannot be read", () => ({get events() { throw new Error("private"); }}),
			"chatRelay could not be read"],
	])("refuses %s and says why", async (_name, offer, problem) => {
		const {events, problems, subscriptions} = await both(offer);
		expect({events, problems, subscriptions}).toEqual({events: [], problems: [problem], subscriptions: 0});
	});

	it("keeps the good event beside a bad one", async () => {
		const {events, problems} = await both(subscribe => (
			{events: {broken: {subscribe}, session_ended: {subscribe, template: "Session ended"}}}
		));
		expect(events).toEqual(["session_ended"]);
		expect(problems).toEqual(["broken needs a template"]);
	});

	it("ignores an option it does not know, and reports a subscribe function that fails", async () => {
		expect((await both(one({sound: "bell"}))).problems).toEqual([]);
		const failing = one({subscribe: () => { throw new Error("private"); }});
		expect((await both(failing)).problems).toEqual(["subscribing to session_ended failed"]);
	});

	it("needs no event when the plugin offers a server variable or has none right now", async () => {
		expect((await both(() => ({serverVariables: {nickname: () => "Main"}}))).problems).toEqual([]);
		expect((await both(() => ({events: {}}))).problems).toEqual([]);
	});
});

describe("Executing an event", () => {
	it("takes the server's record and the data, and returns nothing", async () => {
		const data = {player: "Ada", secret: "hidden"};
		const {calls, problems, results, sent, server} = await both(
			one({template: "{player} left"}), (send, from) => send(from, data),
		);
		expect(calls).toEqual([{event: "session_ended", instance: server, data}]);
		expect(calls[0].instance).toBe(server);
		expect(results).toEqual([undefined]);
		expect(sent).toEqual(["[Nauvis] Ada left"]);
		expect(problems).toEqual([]);
	});

	const throwing = {get id() { throw new Error("private"); }};
	it.each([
		["an ID", 1], ["a name", "Dev One"], ["nothing", undefined], ["null", null], ["another object", {id: 1}],
		["an object that throws", throwing],
	])("does not throw when it gets %s instead of the server, and says so once", async (_name, wrong) => {
		const {calls, problems, results, sent} = await both(one(), send => {
			send(wrong as Instance);
			return send(wrong as Instance);
		});
		expect({calls, results, sent}).toEqual({calls: [], results: [undefined], sent: []});
		expect(problems).toEqual(["session_ended was sent without the server's record from controller.instances"]);
	});

	it("reports a field that is missing and still sends", async () => {
		const {calls, problems, sent} = await both(one({template: "{player} left"}), (send, from) => send(from, {}));
		expect(calls).toHaveLength(1);
		expect(sent).toEqual(["[Nauvis]  left"]);
		expect(problems).toEqual(["session_ended has no usable value for {player}, so it was left blank"]);
	});

	it("reports an async subscribe, whose cleanup would never run", async () => {
		for (const subscribe of [async () => () => {}, async () => { throw new Error("private"); }]) {
			expect((await both(one({subscribe}))).problems).toEqual(["session_ended has an async subscribe function"]);
		}
	});

	it("is too early inside subscribe, and says so", async () => {
		const {calls, problems, sent} = await both(one({subscribe: (send: Send<unknown>) => send(runningInstance())}));
		expect({calls, sent}).toEqual({calls: [], sent: []});
		expect(problems).toEqual(["session_ended was sent inside subscribe, before anything can be posted"]);
	});

	it("does nothing after Chat Relay stops, whatever it is given, and ends the plugin's own setup", async () => {
		const plugin = () => {
			const seen: {send?: Send<unknown>, ended: number} = {ended: 0};
			const subscribe = (send: Send<unknown>) => { seen.send = send; return () => { seen.ended += 1; }; };
			return {seen, chatRelay: one()(subscribe)};
		};
		const real = plugin();
		const server = runningInstance();
		const host = await load(() => real, {}, new Map([[1, server]]));
		host.stop.abort();
		const tested = plugin();
		const kit = connect("demo", tested);
		await kit.stop();
		for (const {seen} of [real, tested]) {
			seen.send!(server);
			// @ts-expect-error An ID instead of the server's record.
			seen.send!(1);
			expect(seen.ended).toBe(1);
		}
		await host.delivered();
		expect([host.sent, host.warnings()]).toEqual([[], []]);
		expect([kit.calls, kit.problems]).toEqual([[], []]);
	});
});

describe("The log", () => {
	const log = async (...args: Parameters<typeof load>) => (await load(...args)).warnings();

	it("says that a plugin's name cannot be used, as the kit does", async () => {
		const chatRelay = one()(() => {});
		const problem = "the plugin's name is reserved or not lower_snake_case";
		expect(await log(() => ({chatRelay}), {}, undefined, undefined, "my-plugin"))
			.toEqual([`[Chat Relay] my-plugin: ${problem}.`]);
		expect(connect("my-plugin", {chatRelay}).problems).toEqual([problem]);
		expect(await log(() => ({}), {}, undefined, undefined, "my-plugin")).toEqual([]);
	});

	it("says once that a copy of the server's record was sent, and posts nothing", async () => {
		const {send: _send, ...host} = await load(ref => {
			copy = () => ref.current!({...runningInstance()} as Instance);
			return {chatRelay: one()((send: Send<unknown>) => { ref.current = send; })};
		}, {}, new Map([[1, runningInstance()]]));
		copy();
		copy();
		await host.delivered();
		expect([host.sent, host.warnings()]).toEqual([[], [
			"[Chat Relay] demo: session_ended was sent with a copy of the server's record from controller.instances.",
		]]);
	});

	it("stays quiet when the first form names no server, as before", async () => {
		let emit: ((...args: unknown[]) => void) | undefined;
		const {warnings, sent, delivered} = await load(() => ({chatRelayV1: {
			events: [{name: "done", label: "Done", description: "Done.", message: "Done", sample: {}}],
			subscribe: (send: typeof emit) => { emit = send; return () => {}; },
		}}));
		for (const wrong of [undefined, null, {}]) { emit?.(wrong, "done", {}); }
		await delivered();
		expect([emit, sent, warnings()]).toEqual([expect.any(Function), [], []]);
	});

	it("says what failed while a plugin is read", async () => {
		const fail = (): never => { throw new Error("private"); };
		expect(await log(() => ({get chatRelay() { return fail(); }})))
			.toEqual(["[Chat Relay] demo: chatRelay could not be read."]);
		expect(await log(() => ({chatRelayV1: {events: 7, subscribe: () => {}}})))
			.toEqual(["[Chat Relay] demo: chatRelayV1 cannot be used."]);
	});

	it("adds nothing when a plugin did not load, because Clusterio reports that itself", async () => {
		expect(await log(() => undefined)).toEqual([]);
	});

	it("never repeats what a plugin in the first form passes as the name of an event", async () => {
		let emit: ((...args: unknown[]) => void) | undefined;
		const host = await load(() => ({chatRelayV1: {
			events: [{name: "done", label: "Done", description: "Done.", message: "Done", sample: {}}],
			subscribe: (send: typeof emit) => { emit = send; return () => {}; },
		}}), {}, new Map([[1, runningInstance()]]));
		for (const name of ["Ada said hello", "fake\nline"]) { emit?.({...runningInstance()}, name, {}); }
		await host.delivered();
		expect([emit, host.sent, host.warnings()]).toEqual([expect.any(Function), [], []]);
		emit?.({...runningInstance()}, "done", {});
		expect(host.warnings()).toEqual([expect.stringContaining("done was sent with a copy")]);
	});

	it("says when a message could not be posted, without the error's own text", async () => {
		const server = runningInstance();
		let post = () => {};
		const host = await load(ref => {
			post = () => ref.current!(server);
			return {chatRelay: one()((send: Send<unknown>) => { ref.current = send; })};
		}, {}, new Map([[1, server]]), key => { throw new Error(`private ${key}`); });
		post();
		await host.delivered();
		expect(host.warnings()).toEqual([
			"[Chat Relay] demo: a message of session_ended could not be prepared or sent.",
		]);
	});

	it("points out server variables under the name of an event's variables, as the kit does", async () => {
		const chatRelay = {...one()(() => {}), variables: {nickname: () => "Main"}};
		const problem = "chatRelay.variables is not used. Server variables belong in chatRelay.serverVariables";
		expect(await log(() => ({chatRelay}))).toEqual([`[Chat Relay] demo: ${problem}.`]);
		expect(connect("demo", {chatRelay})).toMatchObject({events: ["session_ended"], problems: [problem]});
	});

	it("says when the plugin's cleanup failed", async () => {
		const host = await load(() => ({chatRelay: one()(() => () => { throw new Error("private"); })}));
		const warned = new Promise(resolve => { host.logger.warn.mockImplementationOnce(resolve); });
		host.stop.abort();
		await warned;
		expect(host.warnings()).toEqual(["[Chat Relay] demo: its cleanup failed."]);
	});
});

describe("The contract kit", () => {
	it("accepts the frozen plugin of another author", () => {
		const plugin = currentForm();
		const {events, calls, problems} = connect("demo", plugin);
		const server = runningInstance();
		plugin.finish(server, "Ada");
		expect(events).toEqual(["session_ended"]);
		expect(calls.map(({event, instance}) => [event, instance])).toEqual([["session_ended", server]]);
		expect(problems).toEqual([]);
	});

	it("says so when Chat Relay would never find the plugin", () => {
		for (const plugin of [{}, undefined, null]) {
			expect(connect("demo", plugin)).toMatchObject({events: [], problems: ["there is no chatRelay to read"]});
		}
		expect(connect("my-plugin", {chatRelay: one()(() => {})})).toMatchObject({
			events: [], problems: ["the plugin's name is reserved or not lower_snake_case"],
		});
	});

	it("reports what the plugin throws instead of throwing it", async () => {
		const unreadable = {get chatRelay() { throw new Error("private"); }};
		expect(connect("demo", unreadable)).toMatchObject({events: [], problems: ["chatRelay could not be read"]});
		const kit = connect("demo", {chatRelay: one()(() => () => { throw new Error("private"); })});
		await kit.stop();
		expect(kit.problems).toEqual(["the plugin's cleanup failed"]);
	});

	it("ends every event once, also when one of them fails or a test stops it twice", async () => {
		vi.useFakeTimers();
		onTestFinished(() => { vi.useRealTimers(); });
		const order: string[] = [];
		const slow = async () => {
			await new Promise(resolve => { setTimeout(resolve, 1000); });
			order.push("slow ended");
		};
		const events = {
			broken: {subscribe: () => () => { throw new Error("private"); }, template: "Broken"},
			slow: {subscribe: () => slow, template: "Slow"},
		};
		const kit = connect("demo", {chatRelay: {events}});
		const stopping = [kit.stop(), kit.stop()].map(stop => stop.then(() => { order.push("stopped"); }));
		// The clock moves only after all pending promise callbacks, so a stop that did not wait would come first.
		await vi.advanceTimersByTimeAsync(1000);
		await Promise.all(stopping);
		expect(order).toEqual(["slow ended", "stopped", "stopped"]);
		expect(kit.problems).toEqual(["the plugin's cleanup failed"]);
	});
});
