import {describe, expect, it} from "vitest";
import type * as current from "../lib/pluginApi.js";
import {pluginSchema} from "../lib/pluginTemplates.js";
import type * as released from "./compat/plugin-api.js";
// @ts-expect-error A plugin of another author has no types.
import currentForm from "./compat/chatRelay.mjs";
// @ts-expect-error A plugin of another author has no types.
import firstForm from "./compat/chatRelayV1.mjs";
import {load} from "./pluginHost.js";

/* What other people's plugins rely on. If a test here fails, change the relay and not the test. */

type Instance = Parameters<current.Send<unknown>>[0];
const source = {id: 1, status: "running", config: {get: () => false}} as unknown as Instance;

const identity = {
	owner: "demo", key: "demo.session_ended", label: "Session ended", description: "Announce a finished session.",
};

async function run(start: () => {finish: (instance: Instance, player: string) => unknown}, overrides = {}) {
	const plugin = start();
	const host = await load(() => plugin, overrides, new Map([[1, source]]));
	for (const player of ["Ada", "Bob_*"]) {
		plugin.finish(source, player);
		await new Promise(resolve => setImmediate(resolve));
	}
	return host;
}

describe("A plugin written for", () => {
	it("chatRelayV1 of 2.2.0 gets the same rows, messages, icons and saved wording", async () => {
		const {rows, sent, warnings} = await run(firstForm);
		expect(rows).toEqual([{
			...identity,
			sample: "Ada exported Iron plate (30)", fields: {player: "Ada", item: "Iron plate", count: 30},
		}]);
		const icon = "<:iron_plate:222222222222222222>";
		expect(sent).toEqual([
			`[Nauvis] Ada exported ${icon} Iron plate (1250)`,
			`[Nauvis] Bob\\_\\* exported ${icon} Iron plate (1250)`,
		]);
		expect(warnings()).toEqual([]);
		const saved = await run(firstForm, {"demo.session_ended": {
			schema: pluginSchema({player: "", item: "", count: 1}),
			override: "{plugin.player}: {plugin.count} {plugin.item}",
		}});
		expect(saved.sent).toEqual([`Ada: 1250 ${icon} Iron plate`, `Bob\\_\\*: 1250 ${icon} Iron plate`]);
	});

	it("the first version of chatRelay gets the same rows, messages and saved wording", async () => {
		const {rows, sent, warnings} = await run(currentForm);
		expect(rows).toEqual([{
			...identity,
			sample: "Ada built 30 on Nauvis Hub (score 20)", fields: {player: "Ada", built: "30", score: "20"},
			initial: {enabled: true, maintenance: true},
		}]);
		expect(sent).toEqual([
			"[Nauvis] Ada built 1,250 on Nauvis (score 1,200)",
			"[Nauvis] Bob\\_\\* built 1,250 on Nauvis (score 1,200)",
		]);
		expect(warnings()).toEqual([]);
		const saved = await run(currentForm, {"demo.session_ended": {
			schema: pluginSchema({player: "", built: "", score: ""}), override: "{player}: {plugin.built}",
		}});
		expect(saved.sent).toEqual(["Ada: 1,250", "Bob\\_\\*: 1,250"]);
	});

	it("a newer Chat Relay works, because an option it does not know is ignored", async () => {
		const {chatRelay, finish} = currentForm();
		const event = {...chatRelay.events.session_ended, color: "green", defaults: {enabled: true, sound: "bell"}};
		const {sent, warnings} = await run(() => ({
			chatRelay: {...chatRelay, commands: {}, events: {session_ended: event}}, finish,
		}));
		expect(sent).toHaveLength(2);
		expect(warnings()).toEqual([]);
	});

	it("the released types still fits the current ones, with no option removed or renamed", () => {
		// The compiler checks these. `Kept` is false when a released option is gone.
		interface Events {session_ended: {a: number}; day_ended: undefined}
		type Kept<Old, New> = [Exclude<keyof Old, keyof New>] extends [never] ? true : false;
		const plugin = (old: released.ChatRelay<Events>): current.ChatRelay<Events> => old;
		const event = (old: released.EventDefinition<{a: number}>): current.EventDefinition<{a: number}> => old;
		const send = (now: current.Send<{a: number}>): released.Send<{a: number}> => now;
		const kept: [
			Kept<released.ChatRelay<Events>, current.ChatRelay<Events>>,
			Kept<released.EventDefinition<object>, current.EventDefinition<object>>,
			Kept<released.EventDefaults, current.EventDefaults>,
		] = [true, true, true];
		const noData = (now: current.Send<undefined>): released.Send<undefined> => now;
		const events = (old: released.EventDefinitions<Events>): current.EventDefinitions<Events> => old;
		const shown = (old: released.Shown): current.Shown => old;
		const instance = (now: current.Instance): released.Instance => now;
		expect([plugin, event, events, send, noData, shown, instance, kept]).toHaveLength(8);
	});
});
