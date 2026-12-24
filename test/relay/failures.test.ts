import {describe, expect, it, vi} from "vitest";
import {CONNECTED, fakeClock, settle, setup, UNREACHABLE} from "./setup.js";

fakeClock();

type World = ReturnType<typeof setup>;

// An error nobody expected is logged with what Chat Relay was doing. The next line is still posted, and a new token
// still connects the bot.

describe("An unexpected error", () => {
	const error = new Error("socket hang up");
	const gateway = "Messages and commands from Discord do not reach the game. Sending to Discord still works. " +
		"Trying again until it works. Reason";

	it.each<[what: string, doing: string, cause: (world: World) => unknown]>([
		["while a notice is posted", "Notice failed", ({bot, relay}) => {
			vi.spyOn(bot, "send").mockRejectedValueOnce(error);
			relay.hostEvent("East", "connect");
		}],
		["while a plugin's message is posted", "Notice failed", ({bot, relay, world}) => {
			vi.spyOn(bot, "send").mockRejectedValueOnce(error);
			world.config = {...world.config, pluginNotices: {"demo.found": {enabled: true, maintenance: false}}};
			return relay.pluginNotice(world.instances[0], "demo.found", "Found it", () => true);
		}],
		["while it connects with a new token", "Discord reconnect failed", ({bot, relay}) => {
			vi.spyOn(bot, "connect").mockRejectedValueOnce(error);
			relay.tokenChanged();
		}],
		["while it tries to reach Discord again", "Discord reconnect failed", async ({bot, relay}) => {
			bot.status = UNREACHABLE;
			bot.connects = [false];
			await relay.start();
			vi.spyOn(bot, "connect").mockRejectedValueOnce(error);
			await vi.advanceTimersByTimeAsync(30_000);
		}],
		["while it checks the channels", "Discord channel check failed", ({bot, relay}) => {
			vi.spyOn(bot, "inspector").mockReturnValueOnce(async () => { throw error; });
			relay.noticesChanged();
		}],
		["while it starts to listen", gateway, ({bot, relay}) => {
			vi.spyOn(bot, "listen").mockRejectedValueOnce(error);
			relay.gatewayLost();
		}],
	])("%s is logged once as \"%s\", and chat and the connection go on", async (_what, doing, cause) => {
		const world = setup();
		await cause(world);
		await settle();
		const errors = world.logged("error");
		expect(errors).toHaveLength(1);
		expect(errors[0].startsWith(`[Chat Relay] ${doing}:\nError: socket hang up`)).toBe(true);

		await world.relay.chat(world.world.instances[0], 1_800_000_000, "still here");
		expect(world.bot.sent.map(({message}) => message)).toEqual(["[Nauvis] still here"]);

		const connect = vi.spyOn(world.bot, "connect").mockClear();
		const listen = vi.spyOn(world.bot, "listen").mockClear();
		Object.assign(world.bot, {status: CONNECTED, connects: [true]});
		world.relay.tokenChanged();
		await settle();
		expect(connect).toHaveBeenCalledOnce();
		expect(listen).toHaveBeenCalledOnce();
	});
});
