import {describe, expect, it, vi} from "vitest";
import type {SendOutcome} from "../../discord/index.js";
import {actionLine} from "../../lib/outbound.js";
import {DEFAULT, fakeClock, instance, OTHER, settle, setup} from "./setup.js";

fakeClock();

describe("Relay: game to Discord", () => {
	it.each(["CHAT", "SHOUT"])("formats {message} after item and GPS processing for %s", async action => {
		const {bot, relay, world} = setup(undefined, {pingMode: "off", templates: {CHAT: "{message}"}});
		const line = actionLine(action, "Ada: *hi* {user} [item=iron-plate] [gps=1,2]", new Set())!;
		await relay.chat(world.instances[0], 100, line.message, line.kind);
		expect(bot.sent.map(row => row.message)).toEqual(["\\*hi\\* {user} Iron plate"]);
	});

	it("limits the chat that waits while Discord is slow, but still sends a notice", async () => {
		const {relay, world, bot, logged} = setup();
		const send = vi.spyOn(bot, "send").mockReturnValue(new Promise(() => {}));
		for (let line = 0; line < 1100; line++) { void relay.chat(world.instances[0], 123, "hi"); }
		await settle();
		expect(send).toHaveBeenCalledTimes(1000);
		expect(logged("warn").filter(line => line.includes("dropping lines"))).toHaveLength(1);

		void relay.chat(world.instances[0], 123, "joined", "JOIN");
		await settle();
		expect(send).toHaveBeenCalledTimes(1001);
	});

	it("uses the same instance details across shared, player and event templates", async () => {
		const game = {...instance(1, "One"), details: {
			version: "2.0.77", port: 34200, whitelist: true, modPack: "Vanilla Plus",
		}};
		const {relay, bot} = setup([game], {
			template: "{instance_modpack} {content}",
			templates: {
				CHAT: "{user}@{instance_port} {content}", INSTANCE: "{instance_version} {instance_whitelist} {content}",
			},
		});
		await relay.chat(game, 100, "1 rocket launched", "ROCKET");
		await relay.chat(game, 100, "**`Ada`**: hello");
		relay.instanceStatusChanged(game, "starting", "running");
		await vi.waitFor(() => expect(bot.sent).toHaveLength(3));
		expect(bot.sent.map(row => row.message)).toEqual([
			"Vanilla Plus 1 rocket launched", "Ada@34200 hello", "2.0.77 Whitelist Only **INSTANCE One STARTED**",
		]);
	});

	it.each(["CHAT", "SHOUT"])("keeps the sender and body together for existing %s templates", async action => {
		const {bot, relay, world} = setup(undefined, {template: "**{content}** at {instance_name}"});
		const line = actionLine(action, "Ada: a: b {content} [item=iron-plate]", new Set())!;
		await relay.chat(world.instances[0], 100, line.message, line.kind);
		expect(bot.sent[0].message).toBe("**`Ada`: a: b {content} Iron plate** at Nauvis");
	});

	it("posts a line of an instance to the default channel, written with the template", async () => {
		const {bot, relay} = setup();

		await relay.chat(instance(1, "Nauvis"), 1_800_000_000, "**`Ada`**: hello");

		expect(bot.sent).toEqual([{channelId: DEFAULT, message: "[Nauvis] **`Ada`**: hello"}]);
	});

	it("posts to the channel of the instance when it has one", async () => {
		const vulcanus = instance(2, "Vulcanus", OTHER);
		const {bot, relay} = setup([vulcanus]);

		await relay.chat(vulcanus, 1_800_000_000, "hello");

		expect(bot.sent.map(line => line.channelId)).toEqual([OTHER]);
	});

	it("posts nothing for an instance whose channel is off, or is no channel", async () => {
		const off = instance(1, "Nauvis", "off");
		const wrong = instance(2, "Vulcanus", "general");
		const {bot, relay} = setup([off, wrong]);

		await relay.chat(off, 1_800_000_000, "hello");
		await relay.chat(wrong, 1_800_000_000, "hello");

		expect(bot.sent).toEqual([]);
	});

	it("says once that a channel refuses, and asks Discord what the bot may do there", async () => {
		const {bot, relay, logged} = setup();
		bot.outcome = {sent: 0, stopped: {kind: "refused", reason: "Missing Access"}};

		await relay.chat(instance(1, "Nauvis"), 1_800_000_000, "one");
		await relay.chat(instance(1, "Nauvis"), 1_800_000_000, "two");
		await settle();

		expect(logged("warn").filter(text => text.includes("refused a line"))).toHaveLength(1);
		expect(bot.inspected).toEqual([DEFAULT]);
	});

	it("says it again when the channel refuses after it took a line", async () => {
		const {bot, relay, logged} = setup();
		const refused: SendOutcome = {sent: 0, stopped: {kind: "refused", reason: "Missing Access"}};

		bot.outcome = refused;
		await relay.chat(instance(1, "Nauvis"), 1_800_000_000, "one");
		bot.outcome = {sent: 1};
		await relay.chat(instance(1, "Nauvis"), 1_800_000_000, "two");
		bot.outcome = refused;
		await relay.chat(instance(1, "Nauvis"), 1_800_000_000, "three");

		expect(logged("warn").filter(text => text.includes("refused a line"))).toHaveLength(2);
	});

	it("writes every failure that is not the channel's", async () => {
		const {bot, relay, logged} = setup();
		bot.outcome = {sent: 0, stopped: {kind: "failed", error: new Error("socket hang up")}};

		await relay.chat(instance(1, "Nauvis"), 1_800_000_000, "one");
		await relay.chat(instance(1, "Nauvis"), 1_800_000_000, "two");

		expect(logged("error").filter(text => text.includes("socket hang up"))).toHaveLength(2);
	});
});
