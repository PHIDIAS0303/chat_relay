import {readFile} from "node:fs/promises";
import type {ControllerPluginContext} from "@clusterio/controller";
import {describe, expect, it, vi} from "vitest";
import {Check as matches} from "@sinclair/typebox/value";
import {analyzeTemplate, insertPlaceholder} from "../../lib/templateEditor.js";
import {BASE_VARIABLES} from "../../lib/baseVariables.js";
import {MessageTemplate} from "../../lib/messages.js";
import type {Send} from "../../lib/pluginDefinition.js";
import {discoverNotices} from "../../lib/pluginEvents.js";
import {PluginNoticesRequest, PluginTemplatesRequest} from "../../lib/notices.js";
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
	isOn?: (key: string) => boolean,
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
	), stop.signal, () => overrides, isOn);
	const rows = await list.templates();
	// Clusterio refuses the whole list when one row is over a limit.
	expect(matches(PluginTemplatesRequest.Response.jsonSchema, rows)).toBe(true);
	expect(matches(PluginNoticesRequest.Response.jsonSchema, await list())).toBe(true);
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

	it("needs only a trigger and a template when the variables are fields of the data", async () => {
		const run = await load(ref => ({chatRelay: {events: {session_ended: {
			trigger: (send: Send) => { ref.current = send; }, template: "{player} built {built} of {total}",
		}}}}));
		expect(run.rows[0].fields).toEqual({player: "player", built: "built", total: "total"});
		await run.send({...session, secret: "hidden"});
		await run.send({...session, total: null});
		expect(run.sent).toEqual(["[Nauvis] Ada built 1,250 of ", "[Nauvis] Ada built 1,250 of "]);
		expect(run.warnings()).toEqual([expect.stringContaining("session_ended has no usable value for {total}")]);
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
		for (const player of [{}, "https://private.example", "C:\\private", "/srv/private"]) {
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

	it("contains an async variable that fails, when it is loaded and when it is sent", async () => {
		const unhandled = vi.fn();
		process.on("unhandledRejection", unhandled);
		const variables = {player: async () => { throw new Error("private"); }};
		const sending = await load(event({template: "{player} left", variables}));
		await sending.send(session);
		const loading = await load(event({template: "{player} left", variables, example: session}));
		await new Promise(resolve => setImmediate(resolve));
		process.off("unhandledRejection", unhandled);
		expect(unhandled).not.toHaveBeenCalled();
		expect(sending.sent).toEqual(["[Nauvis]  left"]);
		expect(loading.rows).toEqual([]);
		expect([...sending.warnings(), ...loading.warnings()].join()).not.toContain("private");
	});

	it("refuses only the event whose example is too long for the dashboard", async () => {
		const long = Object.fromEntries("abcdef".split("").map(name => [name, () => "x".repeat(95)]));
		const {rows, warnings} = await load(ref => ({chatRelay: {events: {
			session_ended: {...ended(ref), template: "{a} {b} {c} {d} {e} {f}", variables: long, example: {}},
			other: {trigger: () => {}, template: "{big}", variables: {big: () => 1e200}, example: {}},
		}}}));
		expect(rows.map(row => row.key)).toEqual(["demo.other"]);
		expect(warnings()).toEqual([expect.stringContaining("session_ended has an example that is too long")]);
	});

	it("limits how often a template repeats variables, so one event cannot fill a channel", async () => {
		const {rows, warnings} = await load(event({template: "{player}".repeat(9)}));
		expect(rows).toEqual([]);
		expect(warnings()[0]).toContain("more than 8 variables");
	});

	it("keeps harmless slashes and joined emojis, and never splits an emoji", async () => {
		const {send, sent} = await load(event({template: "{player}"}));
		const kept = ["5/10", "AC/DC", "हिन्दी/उर्दू", "👨‍👩‍👧"];
		for (const player of [...kept, `${"x".repeat(98)}😀😀`]) { await send({...session, player}); }
		expect(sent).toEqual([...kept, `${"x".repeat(98)}…`].map(text => `[Nauvis] ${text}`));
	});

	it("does not split an emoji where a long value is cut before it is read", async () => {
		const {send, sent} = await load(event({template: "{player}"}));
		await send({...session, player: `${" ".repeat(990)}${"x".repeat(9)}😀`});
		expect(sent).toEqual([`[Nauvis] ${"x".repeat(9)}`]);
	});

	it("handles a huge value at once", async () => {
		const {send, sent} = await load(event({template: "{player}"}));
		const before = performance.now();
		await send({...session, player: "x".repeat(1_000_000)});
		expect(performance.now() - before).toBeLessThan(500);
		expect(sent).toEqual([`[Nauvis] ${"x".repeat(99)}…`]);
	});

	it("never shows a link or a full path", async () => {
		for (const player of [
			"C:/Users/a", "file:/etc/passwd", "(/home/x)", "path=/srv/x", "'/srv/x'", "see /srv/x", "~/x",
			"../x", "//srv/x",
			"C:\\x", "HTTPS://x.y", "https\u200b://x.y", "discord.gg/abc", "discord.com/invite/abc", "www.x.y",
		]) {
			const {send, sent} = await load(event({template: "{player}"}));
			await send({...session, player});
			expect([player, sent[0]]).toEqual([player, "[Nauvis] "]);
		}
	});

	it("keeps an admin's wording while every variable in it still exists", async () => {
		const schema = pluginSchema({player: "", old: 1});
		const saved = (override: string) => ({"demo.session_ended": {schema, override}});
		for (const [override, result] of [
			["{player}!", "Ada!"], ["{plugin.player}?", "Ada?"], ["{old} {player}", "[Nauvis] Ada built 1,250"],
			["Fixed", "[Nauvis] Ada built 1,250"], ["Now: {content}", "Now: Ada built 1,250"],
		]) {
			const {send, sent} = await load(event({template: "{player} built {built}"}), saved(override));
			await send(session);
			expect(sent).toEqual([result]);
		}
	});

	it("contains a promise of another library that fails", async () => {
		const then = vi.fn((_: unknown, reject: (reason: Error) => void) => reject(new Error("private")));
		const {send, sent} = await load(event({template: "{player} left", variables: {player: () => ({then})}}));
		await send(session);
		expect(then).toHaveBeenCalledOnce();
		expect(sent).toEqual(["[Nauvis]  left"]);
	});

	it("keeps an admin's wording when a plugin moves its number fields from the first form", async () => {
		const saved = {"demo.session_ended": {
			schema: pluginSchema({player: "Ada", built: 30, score: 5}), override: "{plugin.player}: {plugin.built}",
		}};
		const {send, sent} = await load(event(), saved);
		await send(session);
		expect(sent).toEqual(["Ada: 1,250"]);
	});

	it("falls back to the first form when the definition has no usable event", async () => {
		const old = {name: "session_ended", label: "Old", description: "Old", message: "Old", sample: {}};
		for (const chatRelay of [{}, null, {events: {session_ended: {}}}]) {
			const {rows} = await load(() => ({chatRelay, chatRelayV1: {events: [old], subscribe: () => () => {}}}));
			expect(rows).toMatchObject([{label: "Old"}]);
		}
	});

	it("does no work for an event that is off, and keeps the allowance for the others", async () => {
		const read = vi.fn(() => { throw new Error("private"); });
		let on = false;
		const run = await load(event({template: "{player}", variables: {player: read}}), {}, undefined, () => on);
		for (let i = 0; i < 10; i++) { await run.send(session); }
		expect(read).not.toHaveBeenCalled();
		expect(run.warnings()).toEqual([]);
		on = true;
		await run.send(session);
		expect(read).toHaveBeenCalledOnce();
	});

	it("explains a reserved name and accepts an empty description", async () => {
		const {rows, warnings} = await load(ref => ({chatRelay: {events: {
			session_ended: {...ended(ref), description: ""}, core: {trigger: () => {}, template: "Hi"},
		}}}));
		expect(rows).toHaveLength(1);
		expect(warnings()[0]).toContain("reserved");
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
			[{template: "{Player} left"}, "uses {Player} in its template"],
			[{template: "at {servertime}"}, "uses {servertime} in its template"],
			[{template: "{plyer} left", example: session}, "cannot work out {plyer} from its example"],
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

describe("Base variables", () => {
	it("are filled in, known to the editor and named in the guide, all from one list", async () => {
		const guide = await readFile(new URL("../../docs/plugin-notifications.md", import.meta.url), "utf8");
		for (const [name, {example}] of BASE_VARIABLES) {
			const word = `{${name}}`;
			expect(example).toBeTruthy();
			expect(MessageTemplate.parse(`{content} ${word}`).render("Nauvis", "hi", 0)).not.toContain(word);
			expect(analyzeTemplate(`{content} ${word}`).unknown).toEqual([]);
			expect(guide).toContain(`\`${word}\``);
		}
	});
});

describe("Variable names in the editor", () => {
	it("accepts the short name, and keeps a base variable's meaning", () => {
		expect(validatePluginTemplate("{player} left", {player: ""})).toBeUndefined();
		expect(validatePluginTemplate("{instance_name}", {instance_name: ""})).toBeTruthy();
		expect(validatePluginTemplate("{plugin.instance_name}", {instance_name: ""})).toBeUndefined();
		expect(analyzeTemplate("{instance_name} {content}").unknown).toEqual([]);
	});

	it("goes to a variable that is already there in either spelling", () => {
		for (const text of ["Got {plugin.item}", "Got {item}"]) {
			expect(insertPlaceholder(text, "{item}", 0, 0)).toEqual({next: text, caret: text.length});
		}
		expect(insertPlaceholder("Got {plugin.instance_name}", "{instance_name}", 0, 0).next)
			.toBe("{instance_name} Got {plugin.instance_name}");
	});
});

describe("The example in the guide", () => {
	it("saves first, works without Chat Relay and is delivered with it", async () => {
		const guide = await readFile(new URL("../../docs/plugin-notifications.md", import.meta.url), "utf8");
		const code = /```js\r?\n(\/\/ controller\.js[\s\S]*?)```/.exec(guide)![1];
		const stand = "const SessionEnded = {}; export const work = [];" +
			"const saveSession = async () => { work.push(1); };";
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
