import {describe, expect, it, vi} from "vitest";
import {mapNotices} from "../../index.js";
import {actionLine} from "../../lib/outbound.js";
import {DEFAULT, fakeClock, instance, OTHER, settle, setup} from "./setup.js";

fakeClock();

describe("Relay: game to Discord", () => {
	it.each(["{message}", "{user} > {message}"])("keeps destination icons and visible pings in %s", async body => {
		const game = instance(1, "One");
		const {relay, bot, cluster} = setup([game], {templates: {CHAT: body}});
		cluster.emoji = (_, category) => (category === "item" ? {name: "gear", id: DEFAULT} : undefined);
		const line = actionLine("SHOUT", "Ada: [item=gear] [gps=1,2,nauvis]", new Set())!;
		await relay.chat(game, 100, line.message, line.kind);
		const prefix = body.includes("{user}") ? "Ada > " : "";
		expect(bot.sent[0].message).toBe(`${prefix}<:gear:${DEFAULT}> Gear 📍 Nauvis (1, 2)`);
	});

	it("shows item and GPS labels in code while keeping icons in regular chat and literal player text", async () => {
		const game = instance(1, "One");
		const {relay, bot, cluster} = setup([game], {templates: {CHAT: "`{message}` | {message}"}});
		cluster.emoji = (_, category) => ({name: category === "item" ? "iron_plate" : "nauvis", id: DEFAULT});
		const text = `Ada: need [item=iron-plate] [gps=1,2,nauvis] <:typed:${DEFAULT}> ok`;
		const line = actionLine("CHAT", text, new Set())!;
		await relay.chat(game, 100, line.message, line.kind);
		expect(bot.sent[0].message).toBe(
			`\`need Iron plate Nauvis (1, 2) <:typed:${DEFAULT}> ok\` | ` +
			`need <:iron_plate:${DEFAULT}> Iron plate <:nauvis:${DEFAULT}> Nauvis (1, 2) \\<:typed:${DEFAULT}\\> ok`,
		);
	});

	it.each(["CHAT", "SHOUT"])("formats %s independently and keeps item and GPS rendering", async action => {
		const game = {...instance(1, "One"), hostName: "East_1"};
		const {relay, bot, cluster} = setup([game], {
			template: "[{host_name}] {content}", templates: {CHAT: "**{user}** on {host_name} > {content}"},
		});
		cluster.emoji = (_, category) => (category === "item" ? {name: "gear", id: DEFAULT} : undefined);
		const line = actionLine(action, "A*da: {user}: [item=gear] [gps=1,2,nauvis]", new Set())!;
		await relay.chat(game, 100, line.message, line.kind);
		await relay.chat(game, 100, "1 rocket launched", "ROCKET");
		await relay.chat(game, 100, "plain legacy line");
		expect(bot.sent.map(row => row.message)).toEqual([
			`**A\\*da** on East\\_1 > {user}: <:gear:${DEFAULT}> Gear 📍 Nauvis (1, 2)`,
			"[East\\_1] 1 rocket launched", "[East\\_1] plain legacy line",
		]);
	});

	it("uses cached destination servers for item, GPS and notice icons", async () => {
		const one = instance(1, "One");
		const two = instance(2, "Two", OTHER);
		const {relay, bot, cluster} = setup([one, two]);
		bot.servers = new Map([[DEFAULT, "alpha"], [OTHER, "beta"]]);
		vi.spyOn(cluster, "emoji").mockImplementation((_instance, _category, _id, serverId) => ({
			id: DEFAULT, name: serverId ?? "app",
		}));
		const item = "\\[item=iron-plate,quality=rare\\]";
		await relay.chat(two, 100, item);
		expect(bot.inspected).toEqual([]);
		expect(bot.sent[0].message).toBe(`[Two] <:app:${DEFAULT}> Iron plate`);
		await relay.start();
		await settle();
		expect(bot.inspected.splice(0)).toEqual([DEFAULT, OTHER]);
		await relay.chat(one, 101, `${item} \\[gps=1,2,nauvis\\]`);
		await relay.chat(two, 102, item);
		await relay.chat(two, 103, "\\[planet=gleba\\]", "ROCKET");
		expect(bot.sent.slice(1)).toEqual([
			{channelId: DEFAULT, message: `[One] <:alpha:${DEFAULT}> Iron plate <:alpha:${DEFAULT}> Nauvis (1, 2)`},
			{channelId: OTHER, message: `[Two] <:beta:${DEFAULT}> Iron plate`},
			{channelId: OTHER, message: `[Two] <:beta:${DEFAULT}> Gleba`},
		]);
		expect(bot.inspected).toEqual([]);
	});

	it("refreshes server emojis for verified maintenance only and honors Off", async () => {
		const guild = "333333333333333333";
		const games = [instance(1, "One"), instance(2, "Two", "off"), {...instance(3, "Three"), maintenance: OTHER}];
		const {relay, bot, world} = setup(games, {
			defaultChannel: null, defaultServer: guild, toGame: false, toDiscord: false,
			maintenance: {defaultChannel: DEFAULT, selected: mapNotices(() => true)},
		});
		bot.servers = new Map([[DEFAULT, guild], [OTHER, "444444444444444444"]]);
		await relay.start();
		await settle();
		expect(relay.iconServers()).toEqual(new Map([[guild, [1]]]));
		world.config = {...world.config, maintenance: null};
		relay.channelsChanged();
		await settle();
		expect(relay.iconServers().size).toBe(0);
	});

	it("limits server refreshes to known instance routes and drops stale server IDs on reroute", async () => {
		const {relay, bot, cluster, world} = setup([
			instance(1, "One"), instance(2, "Two", OTHER), instance(3, "Three"), instance(4, "Four", "off"),
		]);
		bot.servers = new Map([[DEFAULT, "alpha"], [OTHER, "beta"]]);
		await relay.start();
		await settle();
		expect(cluster.refreshServerIcons).toHaveBeenCalledOnce();
		expect(relay.iconServers()).toEqual(new Map([["alpha", [1, 3]], ["beta", [2]]]));
		world.config = {...world.config, defaultChannel: OTHER};
		relay.channelsChanged();
		expect(relay.iconServers().size).toBe(0);
		await settle();
		expect(relay.iconServers()).toEqual(new Map([["beta", [1, 2, 3]]]));
		expect(cluster.refreshServerIcons).toHaveBeenCalledTimes(2);
	});

	it("relays entity, fluid and virtual signal tags without requiring an item link", async () => {
		const {relay, bot, cluster} = setup();
		vi.spyOn(cluster, "itemNames").mockResolvedValue(new Map([
			["fluid-name.shared", "Cooling water"], ["entity-name.shared", "Pump"],
			["virtual-signal-name.shared", "Status A"],
		]));
		const lookup = vi.spyOn(cluster, "emoji").mockImplementation((_id, category) => (
			category === "fluid" ? undefined : {id: DEFAULT, name: category.replace("-", "_")}
		));
		const message = "\\[entity=shared,quality=rare\\]\\[fluid=shared\\]\\[virtual-signal=shared\\]";
		await relay.chat(instance(1, "Dev"), 100, message);
		expect(lookup.mock.calls.map(call => call.slice(1, 3))).toEqual([
			["entity", "shared"], ["fluid", "shared"], ["virtual-signal", "shared"],
		]);
		expect(bot.sent[0].message).toBe(
			`[Dev] <:entity:${DEFAULT}> Pump Cooling water <:virtual_signal:${DEFAULT}> Status A`
		);
	});

	it("removes all emoji tokens before splitting long mixed messages, including GPS-only links", async () => {
		const {relay, bot, cluster} = setup();
		vi.spyOn(cluster, "emoji").mockReturnValue({id: DEFAULT, name: "cr_123456789012345678901234"});
		const long = "a".repeat(1910);
		await relay.chat(instance(1, "Dev"), 100, `${long}\\[gps=1,2,nauvis\\]`);
		await relay.chat(instance(1, "Dev"), 100, `${long}\\[item=gear,quality=rare\\] \\[planet=nauvis\\]`);
		expect(bot.sent.map(line => line.message)).toEqual([
			`[Dev] ${long}📍 Nauvis (1, 2)`, `[Dev] ${long}Gear Nauvis`,
		]);
	});

	it("uses explicit location links in notices without inferring a location from the instance name", async () => {
		const {relay, bot, cluster} = setup();
		vi.spyOn(cluster, "emoji").mockReturnValue({id: DEFAULT, name: "cr_f"});
		const line = "Launch from \\[space-location=gleba\\] \\[item=gear\\]";
		await relay.chat(instance(1, "Nauvis"), 100, line, "ROCKET");
		expect(bot.sent[0].message).toBe(`[Nauvis] Launch from <:cr_f:${DEFAULT}> Gleba \\[item=gear\\]`);
	});

	it("uses only verified inline emoji IDs and falls back before splitting templated content", async () => {
		const {relay, bot, cluster} = setup();
		const lookup = vi.spyOn(cluster, "emoji").mockReturnValue({id: DEFAULT, name: "cr_a1"});
		const link = "\\[item=iron-plate,quality=rare\\]";
		await relay.chat(instance(1, "Nauvis"), 100, link, "CHAT");
		expect(lookup.mock.calls).toEqual([
			[1, "item", "iron-plate", undefined],
		]);
		expect(bot.sent[0].message).toBe(`[Nauvis] <:cr_a1:${DEFAULT}> Iron plate`);
		const long = "a".repeat(1910);
		await relay.chat(instance(1, "Nauvis"), 100, long + link, "CHAT");
		expect(bot.sent[1].message).toBe(`[Nauvis] ${long}Iron plate`);
	});

	it("skips lookups for ordinary chat and drops links rerouted while reading the export", async () => {
		const {relay, bot, cluster, world} = setup();
		const assets = vi.spyOn(cluster, "itemNames").mockImplementation(async () => {
			world.instances = [instance(1, "Nauvis", OTHER)];
			relay.channelsChanged();
			return new Map();
		});
		await relay.chat(world.instances[0], 100, "hello");
		expect(assets).not.toHaveBeenCalled();
		await relay.chat(world.instances[0], 100, "\\[item=iron-plate\\]");
		expect(bot.sent).toEqual([{channelId: DEFAULT, message: "[Nauvis] hello"}]);
	});
});
