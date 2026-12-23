import {readFile} from "node:fs/promises";
import type {ControllerPluginContext} from "@clusterio/controller";
import {describe, expect, it, vi} from "vitest";
import {analyzeTemplate} from "../../lib/templateEditor.js";
import type {Send} from "../../lib/pluginDefinition.js";
import {discoverNotices} from "../../lib/pluginEvents.js";
import {pluginSchema, validatePluginTemplate, type PluginTemplates} from "../../lib/pluginTemplates.js";
import {encodeOverride} from "../../lib/templateMode.js";
import {Relay, type Cluster, type RelayBot} from "../../relay.js";
import {mockLogger} from "../logger.js";

const session = {player: "Ada", built: 1250, removed: 50};
type Session = typeof session;

function ended(send: {current?: Send}) {
	return {
		trigger: (listener: Send) => { send.current = listener; },
		template: "{player} built {built} (score {score}) on {instance_name}",
		variables: {
			player: (s: Session) => s.player,
			built: (s: Session) => s.built,
			score: (s: Session) => s.built - s.removed,
		},
	};
}

async function load(
	api: (send: {current?: Send}) => unknown, overrides: PluginTemplates = {}, instances?: Map<number, unknown>,
) {
	const sent: string[] = [];
	const ref: {current?: Send} = {};
	const plugin = {name: "demo", controllerEntrypoint: "controller"};
	const source = {id: 1, status: "running", config: {get: () => false}} as unknown as Parameters<Send>[0];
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
	};
	const relay = new Relay(bot as unknown as RelayBot, cluster as unknown as Cluster, logger);
	const stop = new AbortController();
	const context = {
		controller: {
			config: {get: () => true}, pluginInfos: [plugin], loadedPlugins: new Set([plugin]),
			instances: instances ?? new Map([[1, source]]),
		},
		plugins: {checkEnabled: () => true, waitFor: async () => api(ref)}, logger,
	} as unknown as ControllerPluginContext;
	const list = discoverNotices(context, (_source, key, message, active) => (
		relay.pluginNotice(instance, key, message, active)
	), stop.signal, () => overrides);
	const rows = await list.templates();
	const send = async (data?: unknown) => {
		expect(ref.current?.(source, data)).toBeUndefined();
		await new Promise(resolve => setImmediate(resolve));
	};
	return {rows, sent, send, stop, warnings: () => warn.mock.calls.map(call => String(call[0]))};
}

const event = (extra: object = {}) => (ref: {current?: Send}) => (
	{chatRelay: {events: {session_ended: {...ended(ref), ...extra}}}}
);
const wording = (text: string, wrapped = true) => ({"demo.session_ended": {
	schema: pluginSchema({player: "", built: "", score: ""}), override: encodeOverride(text, wrapped),
}});

describe("The chatRelay definition", () => {
	it("calculates the variables and fills in base variables, with nothing else from the author", async () => {
		const {rows, send, sent, warnings} = await load(event());
		expect(rows).toEqual([{
			owner: "demo", key: "demo.session_ended", label: "Session ended", description: "",
			sample: "player built built (score score) on Nauvis Hub",
			fields: {player: "player", built: "built", score: "score"},
		}]);
		await send(session);
		expect(sent).toEqual(["[Nauvis] Ada built 1,250 (score 1,200) on Nauvis"]);
		expect(warnings()).toEqual([]);
	});

	it("shows the author's example in the dashboard", async () => {
		const {rows} = await load(event({example: session, label: "Session report", description: "After a visit."}));
		expect(rows[0]).toMatchObject({
			label: "Session report", description: "After a visit.",
			sample: "Ada built 1,250 (score 1,200) on Nauvis Hub",
			fields: {player: "Ada", built: "1,250", score: "1,200"},
		});
	});

	it("uses the admin's wording with short, full and base names, and the default as content", async () => {
		for (const [text, wrapped, result] of [
			["{player}: {score} on {instance_version}", true, "[Nauvis] Ada: 1,200 on 2.1.0"],
			["{plugin.player} left", false, "Ada left"],
			["Report: {content}", true, "[Nauvis] Report: Ada built 1,250 (score 1,200) on Nauvis"],
			["{player} {unknown} {user}", false, "Ada {unknown} {user}"],
		] as const) {
			const {send, sent} = await load(event(), wording(text, wrapped));
			await send(session);
			expect(sent).toEqual([result]);
		}
	});

	it("keeps values literal and never reads a placeholder out of one", async () => {
		const {send, sent} = await load(event({template: "**{player}**"}));
		await send({...session, player: "{instance_name} *@everyone*"});
		expect(sent).toEqual(["[Nauvis] **{instance\\_name} \\*@\u200beveryone\\***"]);
	});

	it("sends the message with a blank when a variable fails, and says so once without private text", async () => {
		const {send, sent, warnings} = await load(event({template: "{player} built {built}"}));
		for (const player of [undefined, {}, "https://private.example", "C:\\private"]) {
			await send({...session, player});
		}
		await send(null);
		expect(sent).toEqual([...Array(4).fill("[Nauvis]  built 1,250"), "[Nauvis]  built "]);
		expect(warnings().filter(line => line.includes("{player}"))).toHaveLength(1);
		expect(warnings().join()).not.toContain("private");
	});

	it("shortens a long value and joins its lines", async () => {
		const {send, sent} = await load(event({template: "{player}"}));
		await send({...session, player: `a\nb ${"x".repeat(200)}`});
		expect(sent[0]).toBe(`[Nauvis] a b ${"x".repeat(95)}…`);
	});

	it("needs no cleanup from the author, and calls one that is returned", async () => {
		const cleanup = vi.fn();
		const first = await load(event());
		const second = await load(ref => ({chatRelay: {events: {session_ended: {
			...ended(ref), trigger: (listener: Send) => { ref.current = listener; return cleanup; },
		}}}}));
		for (const run of [first, second]) {
			run.stop.abort();
			await run.send(session);
			expect(run.sent).toEqual([]);
			expect(run.warnings()).toEqual([]);
		}
		expect(cleanup).toHaveBeenCalledOnce();
	});

	it("tells the author what is wrong with one event and keeps the others", async () => {
		const variables = {player: () => "Ada"};
		for (const [bad, problem] of [
			[{trigger: undefined}, "needs a trigger function"],
			[{template: ""}, "needs a template"],
			[{template: "{plyer} left"}, "uses {plyer} in its template"],
			[{template: "{content}"}, "uses {content} in its template"],
			[{template: "x".repeat(201)}, "over 200 characters"],
			[{template: "Hi", variables: {instance_name: () => "x"}}, "cannot reuse {instance_name}"],
			[{template: "Hi", variables: {player: "Ada"}}, "needs a function for {player}"],
			[{template: "Hi", variables: {Player: () => "x"}}, "lower_snake_case"],
			[{template: "Hi", variables: Object.fromEntries(Array.from({length: 9}, (_, i) => [`v${i}`, () => i]))},
				"more than 8 variables"],
			[{template: "{player}", variables: {player: (s: Session) => s.player.trim()}, example: {}},
				"cannot work out {player} from its example"],
			[{label: "https://private.example"}, "needs a label of plain text"],
		] as const) {
			const {rows, warnings} = await load(ref => ({chatRelay: {events: {
				session_ended: {...ended(ref), ...bad}, other: {trigger: () => {}, template: "{player}", variables},
			}}}));
			expect(rows.map(row => row.key)).toEqual(["demo.other"]);
			expect(warnings()).toHaveLength(1);
			expect(warnings()[0]).toContain(`demo: session_ended ${problem.startsWith("needs") ? problem : ""}`);
			expect(warnings()[0]).toContain(problem);
		}
	});

	it("contains a broken trigger and definition", async () => {
		const fail = () => { throw new Error("private detail"); };
		for (const trigger of [fail, async () => fail()]) {
			const {rows, warnings} = await load(ref => ({chatRelay: {events: {
				session_ended: {...ended(ref), trigger}, other: {trigger: () => {}, template: "Done"},
			}}}));
			expect(rows).toHaveLength(2);
			expect(warnings()).toEqual(["[Chat Relay] demo: the trigger of session_ended failed."]);
		}
		for (const chatRelay of [null, 7, [], {events: []}, {events: {"a.b": {}}}, {get events() { return fail(); }}]) {
			const {rows, warnings} = await load(() => ({chatRelay}));
			expect(rows).toEqual([]);
			expect(warnings()).toHaveLength(1);
			expect(warnings()[0]).not.toContain("private");
		}
	});

	it("prefers the definition over the first form, so a plugin can offer both", async () => {
		const subscribe = vi.fn(() => () => {});
		const {rows, send, sent} = await load(ref => ({...event()(ref), chatRelayV1: {
			events: [{name: "session_ended", label: "Old", description: "Old", message: "Old", sample: {}}], subscribe,
		}}));
		expect(rows).toHaveLength(1);
		expect(subscribe).not.toHaveBeenCalled();
		await send(session);
		expect(sent).toHaveLength(1);
	});

	it("ignores options from a newer version", async () => {
		const {rows, warnings} = await load(ref => ({chatRelay: {
			variables: {later: () => ""}, ...event({defaults: {enabled: true}})(ref).chatRelay,
		}}));
		expect(rows).toHaveLength(1);
		expect(warnings()).toEqual([]);
	});
});

describe("Variable names in the editor", () => {
	it("accepts the short name, and keeps a base variable's meaning", () => {
		expect(validatePluginTemplate("{player} left", {player: ""})).toBeUndefined();
		expect(validatePluginTemplate("{instance_name}", {instance_name: ""})).toBeTruthy();
		expect(validatePluginTemplate("{plugin.instance_name}", {instance_name: ""})).toBeUndefined();
		expect(analyzeTemplate("{instance_name} {content}").unknown).toEqual([]);
	});
});

describe("The example in the guide", () => {
	it("saves first, works without Chat Relay and is delivered with it", async () => {
		const guide = await readFile(new URL("../../docs/plugin-notifications.md", import.meta.url), "utf8");
		const code = /```js\r?\n(\/\/ controller\.js[\s\S]*?)```/.exec(guide)![1];
		const stand = "const SessionEnded = {}; export const work = [];"
			+ "const saveSession = async () => { work.push(1); };";
		const {work, default: start} = await import(
			/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(stand + code)}`
		);
		let end!: (data: Session, src: {id: number}) => Promise<void>;
		const instances = new Map<number, unknown>([[1, {id: 1, status: "running", config: {get: () => false}}]]);
		const controller = {instances, handle: (_: unknown, handler: typeof end) => { end = handler; }};
		const api = await start({controller});
		await end(session, {id: 1});
		expect(work).toHaveLength(1);
		const {rows, sent, warnings} = await load(() => api, {}, instances);
		expect(rows).toHaveLength(1);
		await end(session, {id: 1});
		await end(session, {id: 2});
		await new Promise(resolve => setImmediate(resolve));
		expect(work).toHaveLength(3);
		expect(sent).toEqual(["[Nauvis] Ada built 1,250 and removed 50 (score 1,200)"]);
		expect(warnings()).toEqual([]);
	});
});
