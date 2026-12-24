import {describe, expect, it, vi} from "vitest";
import {mapNotices} from "../../index.js";
import {DEFAULT, fakeClock, instance, OTHER, settle, setup} from "../relay/setup.js";

// What the relay does today, seen from its two sides: the bot and the cluster. relay.ts can be split without a change
// here. That one server which cannot be reached does not stop the others is promised in test/relay/receive.test.ts.

fakeClock();

describe("An event for both the chat and the maintenance channel", () => {
	it("is posted in maintenance only after Discord has answered for the chat channel", async () => {
		const {bot, relay, world} = setup(undefined, {
			maintenance: {defaultChannel: OTHER, selected: mapNotices(() => true), both: {JOIN: true}},
		});
		bot.servers.set(DEFAULT, "one").set(OTHER, "one");
		const answer = Promise.withResolvers<{sent: number}>();
		const send = vi.spyOn(bot, "send").mockReturnValueOnce(answer.promise);
		const channels = () => send.mock.calls.map(([channel]) => channel);

		const posted = relay.chat(world.instances[0], 1_800_000_000, "Ada joined", "JOIN");
		await settle();
		expect(channels()).toEqual([DEFAULT]);
		answer.resolve({sent: 1});
		await posted;
		expect(channels()).toEqual([DEFAULT, OTHER]);
	});
});

describe("A line from Discord", () => {
	const line = {channelId: DEFAULT, authorName: "Ada", content: "hello"};
	const failures = (logged: ReturnType<typeof setup>["logged"]) => (
		logged("error").filter(text => text.includes("Failed to relay Discord chat to Nauvis")).length
	);

	it("is not printed in the remaining servers when Discord to game is switched off halfway", async () => {
		const {relay, world, cluster} = setup([instance(1, "Nauvis"), instance(2, "Vulcanus")]);
		const print = vi.spyOn(cluster, "print").mockImplementationOnce(async () => {
			world.config = {...world.config, toGame: false};
		});
		await relay.receive(line);
		expect(print.mock.calls).toEqual([[1, "Ada", "hello"]]);
	});

	// Recorded, not promised: a refused Discord channel is logged again after it worked.
	it("is lost without a log line when a server fails, works again and fails a second time", async () => {
		const {relay, world, logged} = setup();
		const receive = async (error: Error | null) => {
			world.printError = error;
			await relay.receive(line);
		};
		await receive(new Error("host is gone"));
		await receive(null);
		expect(world.printed).toHaveLength(1);
		await receive(new Error("host is gone"));
		expect(failures(logged)).toBe(1);

		// Any change of the channel settings starts this over.
		relay.channelsChanged();
		await receive(new Error("host is gone"));
		expect(failures(logged)).toBe(2);
	});
});
