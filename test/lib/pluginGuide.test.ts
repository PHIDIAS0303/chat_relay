import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {beforeAll, describe, expect, it} from "vitest";
import type {InstanceRecord} from "@clusterio/controller";
import {connect, type ChatRelay, type Send} from "../../contract.js";
import {load} from "../pluginHost.js";

/* Every piece of code in docs/plugin-notifications.md, run as it is written there. */

const session = {player: "Ada", built: 1250, removed: 50};
const source = {id: 1, status: "running", config: {get: () => false}} as unknown as InstanceRecord;
let blocks: string[];
let guide: string;
beforeAll(async () => {
	guide = await readFile(new URL("../../docs/plugin-notifications.md", import.meta.url), "utf8");
	blocks = [...guide.matchAll(/```js\r?\n([^]*?)```/g)].map(match => match[1]);
});

/** `around` stands for the author's own code. `CODE` in it is the block. */
async function use(start: string, around: string) {
	const url = (text: string) => `data:text/javascript,${encodeURIComponent(text)}`;
	const code = blocks.find(block => block.trimStart().startsWith(start));
	if (!code) { throw new Error(`The guide has no example that starts with ${start}`); }
	return import(/* @vite-ignore */ url(around.replace("CODE", () => code)));
}
const settled = () => new Promise(resolve => setImmediate(resolve));

describe("The code in the guide", () => {
	it("has a TypeScript example that the compiler checks", async () => {
		const [example, ...others] = [...guide.matchAll(/```ts\r?\n([^]*?)```/g)].map(match => match[1]);
		expect(others).toEqual([]);
		const checked = await readFile(new URL("../guideExample.ts", import.meta.url), "utf8");
		const same = (text: string) => text.replaceAll("\r", "").replaceAll("\t", "    ");
		expect(same(checked)).toContain(
			same(example).replace("@phidias0303/chat_relay/dist/node/contract.js", "../contract.js"),
		);
	});

	it("is all covered here", () => {
		expect(blocks.map(block => block.trimStart().split("\n")[0].trim())).toEqual([
			"// controller.js", "session_ended: {", 'defaults: {enabled: true, channel: "maintenance"},',
			"chatRelay: {", "// contract.test.js", "return {", "// Add this declaration to `events`.",
		]);
	});

	it("saves first, works without Chat Relay and is delivered with it", async () => {
		const {work, default: start} = await use("// controller.js", `const SessionEnded = {}; export const work = [];
			const saveSession = async () => { work.push(1); }; CODE`);
		let end!: (data: typeof session, src: {id: number}) => Promise<void>;
		const instances = new Map([[1, source]]);
		const api = await start({
			controller: {instances, handle: (_: unknown, handler: typeof end) => { end = handler; }},
		});
		await end(session, {id: 1});
		expect(work).toHaveLength(1);
		const {rows, sent, warnings} = await load(() => api, {}, instances);
		expect(rows).toHaveLength(1);
		await end(session, {id: 1});
		await end(session, {id: 2});
		await settled();
		expect(work).toHaveLength(3);
		expect(sent).toEqual(["[Nauvis] Ada built 1,250 and removed 50 (score 1,200)"]);
		expect(warnings()).toEqual([]);
	});

	it("announces an event with two lines, and can start it switched on", async () => {
		const {events, send} = await use("session_ended: {", `let announce;
			export const send = (...args) => announce(...args); export const events = {CODE};`);
		const {options} = await use("defaults:", "export const options = {CODE};");
		Object.assign(events.session_ended, options);
		const {rows, sent} = await load(() => ({chatRelay: {events}}), {}, new Map([[1, source]]));
		expect(rows[0].initial).toEqual({enabled: true, maintenance: true});
		(send as Send<unknown>)(source, session);
		await settled();
		expect(sent).toEqual(["[Nauvis] Ada built 1,250 and removed 50"]);
	});

	it("tests both phases of its own first example with the kit", async () => {
		const run: [string, () => Promise<void>][] = [];
		const startPlugin = async () => {
			const {default: start} = await use("// controller.js", `const SessionEnded = {};
				const saveSession = async () => {}; CODE`);
			let end!: (data: unknown, src: {id: number}) => Promise<void>;
			const plugin = await start({controller: {
				instances: new Map([[1, source]]), handle: (_: unknown, handler: typeof end) => { end = handler; },
			}});
			return {plugin, server: source, endSession: (data: unknown) => end(data, {id: 1})};
		};
		const test = (name: string, body: () => Promise<void>) => { run.push([name, body]); };
		Object.assign(globalThis, {guide: {assert, connect, startPlugin, test}});
		const file = blocks.find(block => block.startsWith("// contract.test.js"))!;
		expect(file).toContain('from "@phidias0303/chat_relay/dist/node/contract.js"');
		const body = file.replace(/^import .*$/gm, "");
		await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(
			`const {assert, connect, startPlugin, test} = globalThis.guide; ${body.replace(/^\/\/.*$/m, "")}`,
		)}`);
		Reflect.deleteProperty(globalThis, "guide");
		expect(run).toHaveLength(2);
		for (const [, check] of run) { await check(); }
	});

	it("offers a variable with the author's own fallback", async () => {
		const {api} = await use("chatRelay: {", "export const api = {CODE};");
		const {display_name: read} = (api.chatRelay as ChatRelay<object>).serverVariables!;
		const server = (config: Record<string, string>) => (
			{config: {get: (field: string) => config[field]}} as unknown as InstanceRecord
		);
		expect(read(server({"server_list.display_name": "Main", "instance.name": "a"}))).toBe("Main");
		expect(read(server({"server_list.display_name": "", "instance.name": "a"}))).toBe("a");
	});

	it("supports older versions through one shared function", async () => {
		const {start, send} = await use("return {", `let announce; export const send = (...args) => announce(...args);
			export const start = () => { CODE };`);
		const {sent} = await load(() => ({chatRelayV1: start().chatRelayV1}), {}, new Map([[1, source]]));
		send(source, session);
		await settled();
		expect(sent).toEqual(["[Nauvis] Ada built 1250"]);
	});

	it("sends an icon with the first form", async () => {
		const {event, calls} = await use("// Add this", `export const calls = []; export let event;
			const instance = {}; const emit = async (...args) => { calls.push(args); };
			CODE; event = cargoEvent;`);
		const chatRelayV1 = {events: [event], subscribe: () => () => {}};
		const {rows, warnings} = await load(() => ({chatRelayV1}));
		expect(rows[0].sample).toBe("Exported Iron plate (Rare)");
		expect(warnings()).toEqual([]);
		expect(calls[0].slice(1)).toEqual(["cargo_summary", {item: "Iron plate", tier: "Rare"}, {
			item: {category: "item", id: "iron-plate"}, tier: {category: "quality", id: "rare"},
		}]);
	});
});
