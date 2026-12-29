import {describe, expect, it, vi} from "vitest";
import {DiscordBot} from "../../discord/index.js";
import {Relay, type RelayBot} from "../../relay.js";
import {DEFAULT, fakeClock, instance, OTHER, setup} from "./setup.js";

fakeClock();

describe("Relay: game to Discord", () => {
	it("uses the base item and planet with a map even when the old badge setting was on", async () => {
		const {relay, bot, cluster, world} = setup();
		Object.assign(world.config, {qualityBadges: true});
		const lookup = vi.spyOn(cluster, "emoji").mockImplementation((_instance, category) => ({
			id: DEFAULT, name: category === "space-location" ? "planet" : "item",
		}));
		const send = vi.spyOn(bot, "send");
		const map = Buffer.from("jpeg");
		const message = "Bring \\[item=processing-unit,quality=legendary\\] to \\[gps=12,34,nauvis\\]";
		await relay.chat(instance(1, "Dev"), 100, message, "CHAT", undefined, async () => map);
		expect(lookup.mock.calls).toContainEqual([1, "space-location", "nauvis", undefined]);
		expect(lookup.mock.calls).toContainEqual([1, "item", "processing-unit", undefined]);
		expect(send).toHaveBeenCalledExactlyOnceWith(DEFAULT,
			`[Dev] Bring <:item:${DEFAULT}> Processing unit to ` +
			`<:planet:${DEFAULT}> Nauvis (12, 34)`, {mapJpeg: map}, expect.any(Function));
	});

	it.each([false, true])("keeps linked items in chat with a GPS ping (map available %s)", async available => {
		const {relay, bot, cluster} = setup();
		const send = vi.spyOn(bot, "send");
		const assets = vi.spyOn(cluster, "itemNames").mockResolvedValue(new Map());
		const map = Buffer.from("jpeg");
		await relay.chat(instance(1, "Nauvis"), 100, "\\[item=iron-plate,quality=rare\\] \\[gps=2,3\\]", "CHAT",
			undefined, async () => (available ? map : undefined));
		expect(assets).toHaveBeenCalledExactlyOnceWith(1);
		expect(send).toHaveBeenCalledExactlyOnceWith(DEFAULT, "[Nauvis] Iron plate 📍 (2, 3)",
			available ? {mapJpeg: map} : undefined, expect.any(Function));
	});

	it.each(["off", "rerouted"])("invalidates a pending Discord item post after a change to %s", async change => {
		const {relay, bot, cluster, world} = setup();
		vi.spyOn(cluster, "itemNames").mockResolvedValue(new Map());
		const sender: RelayBot = bot;
		const send = vi.spyOn(sender, "send");
		await relay.chat(world.instances[0], 100, "\\[item=iron-plate\\] \\[gps=1,2\\]");
		const current = send.mock.calls[0][3];
		expect(current?.()).toBe(true);
		if (change === "off") {
			world.config = {...world.config, pingMode: "off"};
		} else {
			world.config = {...world.config, defaultChannel: OTHER};
			relay.channelsChanged();
		}
		expect(current?.()).toBe(false);
	});

	it.each(["", "Meet here "])("honors Off during a pending map with prefix %j", async prefix => {
		const {relay, bot, world} = setup();
		const send = vi.spyOn(bot, "send");
		const load = async () => {
			world.config = {...world.config, pingMode: "off"};
			return Buffer.from("old map");
		};
		await relay.chat(instance(1, "Nauvis"), 100, `${prefix}\\[gps=1,2\\]`, "CHAT", undefined, load);
		if (prefix) {
			expect(send).toHaveBeenCalledExactlyOnceWith(
				DEFAULT, "[Nauvis] Meet here", undefined, expect.any(Function),
			);
		} else {
			expect(send).not.toHaveBeenCalled();
		}
	});

	it("drops a pending image when Map is switched off and keeps the coordinates", async () => {
		const {relay, bot, world} = setup();
		const send = vi.spyOn(bot, "send");
		await relay.chat(instance(1, "Nauvis"), 100, "\\[gps=1,2\\]", "CHAT", undefined, async () => {
			world.config = {...world.config, pingMaps: false};
			return Buffer.from("old map");
		});
		expect(send).toHaveBeenCalledExactlyOnceWith(DEFAULT, "[Nauvis] 📍 (1, 2)", undefined, expect.any(Function));
	});

	it.each([false, true])("keeps text after Map is disabled during the first post (refused: %s)", async refused => {
		const {world, cluster, logger} = setup();
		const posts: string[] = [];
		let attachments = 0;
		const bot = new DiscordBot(logger, vi.fn(), vi.fn(), {
			gateway: vi.fn(),
			rest: () => ({
				patch: vi.fn(), delete: vi.fn(),
				get: async () => ({id: "42", username: "Relay", flags: 0}),
				post: async (_, {body, files}) => {
					if (files) {
						attachments += 1;
						world.config = {...world.config, pingMaps: false};
						if (refused) { throw Object.assign(new Error("Permission changed"), {code: 50013}); }
					}
					posts.push((body as {content: string}).content);
				},
			}),
		});
		await bot.connect("test");
		const relay = new Relay(bot, cluster, logger);
		const message = `\\[gps=1,2\\] ${"word ".repeat(420)}end`;
		await relay.chat(world.instances[0], 100, message, "CHAT", undefined, async () => Buffer.from("map"));
		expect(attachments).toBe(1);
		expect(posts).toHaveLength(2);
		expect(posts[0]).toContain("📍 (1, 2)");
		expect(posts[1]).toMatch(/end$/);
	});

	it("does not deliver a pending map through a replacement bot", async () => {
		const {relay, bot, world} = setup();
		await relay.chat(instance(1, "Nauvis"), 100, "\\[gps=1,2\\]", "CHAT", undefined, async () => {
			world.config = {...world.config, token: "replacement"};
			return Buffer.from("old map");
		});
		expect(bot.sent).toHaveLength(0);
	});

	it("never contacts Atlas for an opted-out instance", async () => {
		const game = instance(1, "Nauvis", "off");
		const {relay, bot} = setup([game]);
		const load = vi.fn(async () => undefined);
		await relay.chat(game, 100, "(1, 2)", "CHAT", undefined, load);
		expect(load).not.toHaveBeenCalled();
		expect(bot.sent).toHaveLength(0);
	});

	it("uses the routed channel, checks Attach Files and drops an in-flight map on a reroute", async () => {
		const {relay, bot, world} = setup();
		const load = vi.fn(async (channel: string, allowed: () => Promise<boolean>) => {
			expect(channel).toBe(DEFAULT);
			if (!await allowed()) { return undefined; }
			world.config = {...world.config, defaultChannel: OTHER};
			relay.channelsChanged();
			return Buffer.from("image");
		});
		const chat = (route = "") => relay.chat(instance(1, "Nauvis", route), 100, "(1, 2)", "CHAT", undefined, load);
		await chat();
		expect(bot.sent).toHaveLength(1);
		bot.access = {...bot.access, canAttach: true};
		await chat();
		expect(bot.sent).toHaveLength(1);
	});
});
