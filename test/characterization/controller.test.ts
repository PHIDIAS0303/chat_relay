import type {InstanceStatus} from "@clusterio/lib";
import {describe, expect, vi} from "vitest";
import {DiscordBot} from "../../discord/index.js";
import {ActiveModPackEvent, ChatEvent, PluginNoticesRequest} from "../../index.js";
import {fromInstance, modPack} from "../controller.js";
import {CHAT, it as base, NOW} from "../controllerFixtures.js";
import {demoPlugin} from "../demoPlugin.js";

// What the controller plugin does today, seen from outside: through its requests, its hooks, what Discord is asked and
// what is logged. controller.ts can be split without a change here. The posting of held joins and leaves when transfer
// detection is turned off is recorded in test/transfers.test.ts.

const PLAYED = {factorioVersion: "2.0.77", gamePort: 34200} as const;
const SET = {factorioVersion: "2.0.1", gamePort: 1000} as const;

const it = base
	/** Starts a server that is set to version 2.0.1, port 1000 and Pack 42. */
	.extend("server", ({start, bot}) => async (status: InstanceStatus) => {
		const {call, changeStatus, delivered, records: [record]} = await start({
			"chat_relay.message_template": "{instance_version} {instance_port} {instance_modpack}: {content}",
			"controller.default_mod_pack_id": 42,
		}, {
			instances: [{
				id: 1, status, ...PLAYED,
				settings: {"factorio.version": SET.factorioVersion, "factorio.game_port": SET.gamePort},
			}],
			packs: [modPack(42)],
		});
		const posted = () => bot.send.mock.calls.map(([channel, text]) => [channel, text]);
		const change = async (next: InstanceStatus, game: typeof PLAYED | typeof SET = PLAYED) => {
			bot.send.mockClear();
			await changeStatus(record, next, game);
			await delivered();
			return posted();
		};
		return {call, change, posted};
	})
	/** The server while it runs a game with other values than those that are set. */
	.extend("change", async ({server}) => {
		const {call, change} = await server("starting");
		await call(new ActiveModPackEvent("Space Age"), fromInstance(1));
		await change("running");
		return change;
	});

describe("The controller starts", () => {
	it("by connecting to Discord, and reads what other plugins offer after that", async ({start, bot}) => {
		const order: string[] = [];
		const connecting = Promise.withResolvers<void>();
		const answer = Promise.withResolvers<void>();
		bot.connect.mockImplementation(async () => {
			order.push("connects");
			connecting.resolve();
			await answer.promise;
			order.push("connected");
			return true;
		});
		const subscribe = () => { order.push("demo is asked for its events"); };
		const starting = start({}, {others: demoPlugin({subscribe}).others});
		await connecting.promise;
		answer.resolve();
		await starting;
		expect(order).toEqual(["connects", "connected", "demo is asked for its events"]);
	});

	it("without waiting for a slow plugin, but answers the list of plugin events only once it has loaded", async (
		{start},
	) => {
		const loading = Promise.withResolvers<unknown>();
		const {call} = await start({}, {others: {demo: loading.promise}});
		// The plugin loads after the question. An answer that did not wait would be an empty list.
		const answer = call(new PluginNoticesRequest());
		loading.resolve(demoPlugin({
			template: "Found {what}", example: {what: "ore"}, label: "Ore found", description: "A drill found ore.",
		}).others.demo);
		expect(await answer).toEqual([{
			owner: "demo", key: "demo.found", sample: "Found ore",
			label: "Ore found", description: "A drill found ore.",
		}]);
	});
});

describe("The controller shuts down", () => {
	it("by posting a held departure, then stops other plugins, then closes the bot", async ({start, bot}) => {
		const order: string[] = [];
		const stop = () => { order.push("demo stopped"); };
		const {call, stop: stopController} = await start({}, {others: demoPlugin({subscribe: () => stop}).others});
		vi.spyOn(DiscordBot.prototype, "close").mockImplementation(async () => { order.push("bot closed"); });
		const posting = Promise.withResolvers<void>();
		const answer = Promise.withResolvers<void>();
		bot.send.mockImplementation(async (_channel, text) => {
			posting.resolve();
			await answer.promise;
			order.push(`posted ${text}`);
			return {sent: 1};
		});
		await call(new ChatEvent("Nauvis", NOW.toISOString(), "Ada left", "LEAVE", undefined, undefined, undefined,
			{player: "Ada", online: 0}, {id: "1", name: "Ada", delayed: false}), fromInstance(1));
		expect(bot.send).not.toHaveBeenCalled();

		const stopping = stopController();
		await posting.promise;
		expect(order).toEqual([]);
		answer.resolve();
		await stopping;
		expect(order).toEqual(["posted Ada left", "demo stopped", "bot closed"]);
	});
});

describe("The version, port and mod pack of a game", () => {
	it("are still those of the game that ended in the notice that it stopped", async ({change}) => {
		await change("stopping");
		expect(await change("stopped")).toEqual([
			[CHAT, "2.0.77 34200 Space Age: **INSTANCE Instance 1 STOPPED**"],
		]);
	});

	it("are still those of the game that ended without shutting down", async ({change}) => {
		expect(await change("stopped")).toEqual([
			[CHAT, "2.0.77 34200 Space Age: **INSTANCE Instance 1 STOPPED WITHOUT SHUTTING DOWN**"],
		]);
	});

	it("are those that are set for the next start once the server has stopped", async ({change}) => {
		await change("stopping");
		await change("stopped");
		await change("starting", SET);
		expect(await change("running", SET)).toEqual([
			[CHAT, "2.0.1 1000 Pack 42: **INSTANCE Instance 1 STARTED**"],
		]);
	});

	it("are the real version and port of a game that was running before the controller started", async ({server}) => {
		const {call, posted} = await server("running");
		await call(new ChatEvent("Nauvis", NOW.toISOString(), "Ada: hi", "CHAT"), fromInstance(1));
		expect(posted()).toEqual([[CHAT, "2.0.77 34200 Pack 42: Ada: hi"]]);
	});
});
