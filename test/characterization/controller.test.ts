import {describe, expect, it, vi} from "vitest";
import {DiscordBot} from "../../discord/index.js";
import {ActiveModPackEvent, ChatEvent, PluginNoticesRequest} from "../../index.js";
import {fromInstance, modPack, startController} from "../controller.js";
import {CHAT, isolated, NOW, setup} from "../controllerSetup.js";

// What the controller plugin does today, seen from outside: through its requests, its hooks, what Discord is asked and
// what is logged. controller.ts can be split without a change here. The posting of held joins and leaves when transfer
// detection is turned off is recorded in test/transfers.test.ts.

isolated();

const settled = () => new Promise(resolve => setImmediate(resolve));

describe("The controller starts", () => {
	it("by connecting to Discord, and reads what other plugins offer after that", async () => {
		const order: string[] = [];
		const {prototype} = DiscordBot;
		vi.spyOn(prototype, "connect").mockImplementation(async () => {
			order.push("connects");
			await settled();
			order.push("connected");
			return true;
		});
		vi.spyOn(prototype, "listen").mockResolvedValue(true);
		vi.spyOn(prototype, "inspector").mockReturnValue(null);
		const subscribe = () => { order.push("demo is asked for its events"); };
		await startController({others: {demo: {chatRelay: {events: {found: {subscribe, template: "Found it"}}}}}});
		await settled();
		expect(order).toEqual(["connects", "connected", "demo is asked for its events"]);
	});

	it("without waiting for a slow plugin, but answers the list of plugin events only once it has loaded", async () => {
		const loading = Promise.withResolvers<unknown>();
		const {call} = await setup({}, undefined, undefined, {demo: loading.promise});
		const answered = vi.fn();
		const answer = call(new PluginNoticesRequest()).finally(answered);
		await settled();
		expect(answered).not.toHaveBeenCalled();

		loading.resolve({chatRelay: {events: {found: {
			subscribe: () => {}, template: "Found {what}", example: {what: "ore"}, label: "Ore found",
			description: "A drill found ore.",
		}}}});
		expect(await answer).toEqual([{
			owner: "demo", key: "demo.found", sample: "Found ore",
			label: "Ore found", description: "A drill found ore.",
		}]);
	});
});

describe("The controller shuts down", () => {
	it("by posting a held departure, then stops other plugins, then closes the bot", async () => {
		const order: string[] = [];
		const stop = () => { order.push("demo stopped"); };
		const {call, hooks, bot} = await setup({}, undefined, undefined, {
			demo: {chatRelay: {events: {found: {subscribe: () => stop, template: "Found it"}}}},
		});
		vi.spyOn(DiscordBot.prototype, "close").mockImplementation(async () => { order.push("bot closed"); });
		bot.send.mockImplementation(async (_channel, text) => {
			await settled();
			order.push(`posted ${text}`);
			return {sent: 1};
		});
		await call(new ChatEvent("Nauvis", NOW.toISOString(), "Ada left", "LEAVE", undefined, undefined, undefined,
			{player: "Ada", online: 0}, {id: "1", name: "Ada", delayed: false}), fromInstance(1));
		await settled();
		expect(order).toEqual([]);

		await hooks.shutdown.invoke();
		expect(order).toEqual(["posted Ada left", "demo stopped", "bot closed"]);
	});
});

describe("The version, port and mod pack of a game", () => {
	const PLAYED = {factorioVersion: "2.0.77", gamePort: 34200} as const;
	const SET = {factorioVersion: "2.0.1", gamePort: 1000} as const;
	type Status = "starting" | "running" | "stopping" | "stopped";

	/** A server that is set to version 2.0.1, port 1000 and Pack 42. */
	async function server(status: Status) {
		const {hooks, records: [record], call, bot} = await setup({
			"chat_relay.message_template": "{instance_version} {instance_port} {instance_modpack}: {content}",
			"controller.default_mod_pack_id": 42,
		}, [{
			id: 1, status, ...PLAYED,
			settings: {"factorio.version": SET.factorioVersion, "factorio.game_port": SET.gamePort},
		}], [modPack(42)]);
		const posted = () => bot.send.mock.calls.map(([channel, text]) => [channel, text]);
		const change = async (next: Status, game: typeof PLAYED | typeof SET = PLAYED) => {
			const previous = record.status;
			// Clusterio always reports the port. The version is the real one only while the game is running.
			const {factorioVersion} = next === "running" ? game : SET;
			Object.assign(record, {status: next, gamePort: game.gamePort, factorioVersion});
			bot.send.mockClear();
			await hooks.instanceStatusChanged.invoke(record, previous);
			await settled();
			return posted();
		};
		return {call, change, posted};
	}

	/** The server while it runs a game with other values than those that are set. */
	async function played() {
		const {call, change} = await server("starting");
		await call(new ActiveModPackEvent("Space Age"), fromInstance(1));
		await change("running");
		return change;
	}

	it("are still those of the game that ended in the notice that it stopped", async () => {
		const change = await played();
		await change("stopping");
		expect(await change("stopped")).toEqual([
			[CHAT, "2.0.77 34200 Space Age: **INSTANCE Instance 1 STOPPED**"],
		]);
	});

	it("are still those of the game that ended without shutting down", async () => {
		const change = await played();
		expect(await change("stopped")).toEqual([
			[CHAT, "2.0.77 34200 Space Age: **INSTANCE Instance 1 STOPPED WITHOUT SHUTTING DOWN**"],
		]);
	});

	it("are those that are set for the next start once the server has stopped", async () => {
		const change = await played();
		await change("stopping");
		await change("stopped");
		await change("starting", SET);
		expect(await change("running", SET)).toEqual([
			[CHAT, "2.0.1 1000 Pack 42: **INSTANCE Instance 1 STARTED**"],
		]);
	});

	it("are the real version and port of a game that was running before the controller started", async () => {
		const {call, posted} = await server("running");
		await call(new ChatEvent("Nauvis", NOW.toISOString(), "Ada: hi", "CHAT"), fromInstance(1));
		await settled();
		expect(posted()).toEqual([[CHAT, "2.0.77 34200 Pack 42: Ada: hi"]]);
	});
});
