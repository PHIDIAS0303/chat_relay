import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

import {actionLine} from "../lib/outbound.js";
import {DiscordBot, type ChannelAccess, type SendOutcome} from "../discord/index.js";
import {BotStatus, mapNotices} from "../index.js";
import type {ChannelId, InstanceView} from "../lib/channels.js";
import {IconSync} from "../lib/iconSync.js";
import {watchIcons} from "../lib/iconWatcher.js";
import {discoverNotices, type Emit, type PluginMessage} from "../lib/pluginEvents.js";
import {INSTANCE_CHANNEL} from "../lib/settings.js";
import {Relay, type Cluster, type RelayBot, type RelayConfig} from "../relay.js";
import {startController} from "./controller.js";
import {mockLogger} from "./logger.js";

const DEFAULT = "111111111111111111";
const OTHER = "222222222222222222";

const CONNECTED = new BotStatus("connected", "FactoBot", true, "445403843602153475");
const NO_INTENT = new BotStatus("connected", "FactoBot", false, "445403843602153475");
const UNREACHABLE = new BotStatus("unreachable", null, null);
const REFUSED = new BotStatus("refused", null, null);

/** A bot that reaches nothing. What Discord would answer is set on it. */
class FakeBot implements RelayBot {
	status = CONNECTED;
	/** What `connect` returns, one per call. The last one stays. */
	connects: boolean[] = [true];
	/** What `listen` returns, or the error it fails with, one per call. The last one stays. */
	listens: (boolean | Error)[] = [true];
	intentChanged = false;
	outcome: SendOutcome = {sent: 1};
	access: ChannelAccess = {label: "#chat in Factory", problems: []};
	servers = new Map<string, string>();

	readonly calls: string[] = [];
	readonly sent: {channelId: string, message: string}[] = [];
	readonly inspected: string[] = [];

	private next<T>(answers: T[]): T {
		return answers.length > 1 ? answers.shift()! : answers[0]!;
	}

	markConnecting(): void {
		this.calls.push("markConnecting");
	}

	async connect(token: string | undefined): Promise<boolean> {
		this.calls.push(`connect ${token ?? "-"}`);
		return this.next(this.connects);
	}

	async refreshIntent(): Promise<boolean> {
		return this.intentChanged;
	}

	async listen(chat: boolean, commands: boolean): Promise<boolean> {
		this.calls.push(`listen ${chat}${commands ? " with commands" : ""}`);
		const answer = this.next(this.listens);
		if (answer instanceof Error) { throw answer; }
		return answer;
	}

	async send(channelId: ChannelId, message: string): Promise<SendOutcome> {
		this.sent.push({channelId, message});
		return this.outcome;
	}

	inspector() {
		return async (channelId: ChannelId) => {
			this.inspected.push(channelId);
			const guildId = this.servers.get(channelId);
			if (guildId) {
				const place = {guildId, guildName: "Factory", guildIcon: null, channelName: "chat"};
				return {...this.access, place};
			}
			return this.access;
		};
	}

	async close(): Promise<void> {
		this.calls.push("close");
	}

	count(call: string): number {
		return this.calls.filter(made => made === call).length;
	}
}

const instance = (id: number, name: string, channel: unknown = "", running = true): InstanceView => ({
	id, name, channel, running,
});

const notices = mapNotices(item => item.enabled);

function setup(instances: InstanceView[] = [instance(1, "Nauvis")], config: Partial<RelayConfig> = {}) {
	const bot = new FakeBot();
	const world = {
		instances,
		config: {
			token: "token-one",
			pingMode: "map-preview",
			defaultChannel: DEFAULT,
			maintenance: null,
			template: "[{instance_name}] {content}",
			invite: "",
			notices,
			...config,
		} as RelayConfig,
		printed: [] as {instanceId: number, authorName: string, message: string}[],
		printError: null as Error | null,
	};
	const cluster: Cluster = {
		config: () => world.config,
		refreshIcons: vi.fn(),
		refreshServerIcons: vi.fn(),
		itemNames: async () => new Map(),
		emoji: () => undefined,
		instances: () => world.instances,
		print: async (instanceId, authorName, message) => {
			if (world.printError) { throw world.printError; }
			world.printed.push({instanceId, authorName, message});
		},
	};
	const logger = mockLogger();
	const relay = new Relay(bot, cluster, logger);
	const logged = (level: "verbose" | "warn" | "error") => logger[level].mock.calls.map(([text]) => String(text));

	return {bot, world, cluster, relay, logger, logged};
}

/** Let everything that is queued run. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("Independent Discord routing", () => {
	const guild = "333333333333333333";
	const maintenance = {defaultChannel: OTHER, selected: mapNotices(() => true)};
	it("keeps legacy chat on in both directions and sends notices once", async () => {
		const {relay, world, bot} = setup(undefined, {maintenance});
		await relay.chat(world.instances[0], 123, "hello");
		await relay.receive({channelId: DEFAULT, authorName: "Ada", content: "hi"});
		bot.servers.set(DEFAULT, guild).set(OTHER, guild);
		await relay.chat(world.instances[0], 123, "joined", "JOIN");
		expect(world.printed).toHaveLength(1);
		expect(bot.sent.map(line => line.channelId)).toEqual([DEFAULT, OTHER]);
	});

	it.each([null, "off"])("allows maintenance with default %s but honors instance Off", async defaultChannel => {
		const {relay, world, bot} = setup([instance(1, "One"), instance(2, "Two", "off")], {
			defaultChannel, defaultServer: guild, maintenance,
		});
		bot.servers.set(OTHER, guild);
		for (const game of world.instances) { await relay.chat(game, 123, "joined", "JOIN"); }
		relay.hostEvent("Host", "connect");
		await settle();
		expect(bot.sent.map(line => line.channelId)).toEqual([OTHER, OTHER]);
	});

	it("blocks a maintenance-only destination in another server", async () => {
		const {relay, world, bot} = setup(undefined, {defaultChannel: null, defaultServer: guild, maintenance});
		bot.servers.set(OTHER, "other");
		await relay.chat(world.instances[0], 123, "joined", "JOIN");
		expect(bot.sent).toHaveLength(0);
	});

	it.each([[true, false], [false, true], [false, false]])("gates chat independently %s %s",
		async (toDiscord, toGame) => {
			const {relay, world, bot} = setup(undefined, {toDiscord, toGame});
			await relay.chat(world.instances[0], 123, "hello");
			await relay.receive({channelId: DEFAULT, authorName: "Ada", content: "hi"});
			await relay.chat(world.instances[0], 123, "joined", "JOIN");
			expect(world.printed).toHaveLength(Number(toGame));
			expect(bot.sent).toHaveLength(1 + Number(toDiscord));
		});

	it("sends both built-in and plugin alerts to both channels without duplicating chat", async () => {
		const {relay, world, bot} = setup(undefined, {
			maintenance: {...maintenance, both: {JOIN: true}},
			pluginNotices: {"demo.done": {enabled: true, maintenance: true, both: true}},
		});
		bot.servers.set(DEFAULT, guild).set(OTHER, guild);
		await relay.chat(world.instances[0], 123, "joined", "JOIN");
		await relay.pluginNotice(world.instances[0], "demo.done", "done", () => true);
		expect(bot.sent.map(line => line.channelId)).toEqual([DEFAULT, OTHER, DEFAULT, OTHER]);
	});
});

describe("Provider notifications", () => {
	const key = "surface_export.export_finished";
	const active = () => true;
	const pluginNotices = {[key]: {enabled: true, maintenance: true}};
	const maintenance = {defaultChannel: OTHER, selected: notices};

	it("still skips silent status transitions before checking maintenance permissions", async () => {
		const {relay, bot, world} = setup(undefined, {pluginNotices, maintenance});
		relay.instanceStatusChanged(world.instances[0], "running", "unknown");
		relay.hostEvent("Local", "resume");
		await settle();
		expect(bot.inspected).toEqual([]);
		expect(bot.sent).toEqual([]);
	});

	it("scopes v1 icons to the emitting record and the verified maintenance server at delivery", async () => {
		const games = [instance(1, "Nauvis"), instance(2, "Vulcanus")];
		const {relay, cluster, bot, world, logger} = setup(games, {pluginNotices, maintenance});
		const plugin = {name: "surface_export", controllerEntrypoint: "controller", instanceEntrypoint: "instance"};
		const config = {get: (field: string) => field !== "instance.is_template"};
		const instances = new Map(games.map(({id}) => [id, {id, config, status: "running"}]));
		let emit!: Emit;
		const provider = {
			events: [{name: "export_finished", label: "Export", description: "Test export",
				message: "Saved {item} ({tier})", sample: {item: "Iron ore", tier: "Rare"}}],
			subscribe(publish: Emit) { emit = publish; return () => {}; },
		};
		const context = {
			controller: {pluginInfos: [plugin], loadedPlugins: new Set([plugin]), instances, config},
			plugins: {checkEnabled: () => true, waitFor: async () => ({chatRelayV1: provider})}, logger,
		};
		const ctx = context as unknown as ControllerPluginContext;
		const list = discoverNotices(ctx, (source, event, message, current) => (
			relay.pluginNotice(games[source.id - 1], event, message, current)
		), new AbortController().signal);
		expect((await list())[0].sample).toBe("Saved Iron ore (Rare)");
		const emoji = {name: "iron_ore", id: "333333333333333333"};
		const lookup = vi.fn<Cluster["emoji"]>((id, category, prototype, server) => (
			id === 1 && category === "item" && prototype === "iron-ore" && server === "one" ? emoji : undefined
		));
		cluster.emoji = lookup;
		bot.servers.set(DEFAULT, "one");
		bot.servers.set(OTHER, "one");
		const send = (id: number) => emit(instances.get(id)! as Parameters<Emit>[0], "export_finished",
			{item: "Iron ore", tier: "Rare"}, {
				item: {category: "item", id: "iron-ore"}, tier: {category: "quality", id: "rare"},
			});
		const pending = send(1);
		expect(lookup).not.toHaveBeenCalled();
		await pending;
		await send(2);
		expect(lookup).toHaveBeenCalledWith(2, "quality", "rare", "one");
		expect(bot.sent).toEqual([
			{channelId: OTHER, message: "[Nauvis] Saved <:iron_ore:333333333333333333> Iron ore (Rare)"},
			{channelId: OTHER, message: "[Vulcanus] Saved Iron ore (Rare)"},
		]);
		lookup.mockClear();
		world.config = {...world.config, pluginNotices: {}};
		await send(1);
		expect(lookup).not.toHaveBeenCalled();
		expect(bot.sent).toHaveLength(2);
	});

	it("keeps the notice readable if the optional icon source fails", async () => {
		const {relay, cluster, bot, world} = setup(undefined, {pluginNotices});
		cluster.emoji = () => { throw new Error("unavailable"); };
		await relay.pluginNotice(world.instances[0], key, {
			text: "Iron ore", icons: [{category: "item", id: "iron-ore", offset: 0}],
		}, active);
		expect(bot.sent).toEqual([{channelId: DEFAULT, message: "[Nauvis] Iron ore"}]);
	});

	it("keeps text when a verified emoji would overflow the notice or repeated template", async () => {
		const {relay, cluster, bot, world} = setup(undefined, {pluginNotices});
		cluster.emoji = () => ({name: "iron_ore", id: "333333333333333333"});
		const publish = (text: string) => {
			const message: PluginMessage = {text, icons: [{category: "item", id: "iron-ore", offset: 0}]};
			return relay.pluginNotice(world.instances[0], key, message, active);
		};
		await publish("A".repeat(512));
		world.config = {...world.config, template: "{content}".repeat(4)};
		await publish("B".repeat(470));
		expect(bot.sent.map(row => row.message)).toEqual([`[Nauvis] ${"A".repeat(512)}`, "B".repeat(1880)]);
	});

	it("starts off and uses the live template and chat route when enabled without separate maintenance", async () => {
		const {relay, world, bot} = setup();
		const publish = () => relay.pluginNotice(world.instances[0], key, "Completed", active);
		await publish();
		world.config = {...world.config, pluginNotices, template: "**{instance_name}** {content}"};
		await publish();
		await relay.pluginNotice(world.instances[0], key, "Removed", () => false);
		world.instances[0] = instance(1, "Nauvis", "off");
		relay.channelsChanged();
		await publish();
		expect(bot.sent).toEqual([{channelId: DEFAULT, message: "**Nauvis** Completed"}]);
	});

	it.each([null, "invalid", DEFAULT, OTHER])("never falls back from unavailable maintenance %s", async channel => {
		const {relay, world, bot} = setup(undefined, {
			pluginNotices, maintenance: {...maintenance, defaultChannel: channel},
		});
		bot.servers.set(DEFAULT, "one");
		bot.servers.set(OTHER, "two");
		await relay.pluginNotice(world.instances[0], key, "Private", active);
		await relay.chat(world.instances[0], 100, "Normal chat");
		expect(bot.sent).toEqual([{channelId: DEFAULT, message: "[Nauvis] Normal chat"}]);
	});

	it("drops stale deliveries when disabled while verifying servers and routes only same-server notices", async () => {
		const {relay, world, bot} = setup(undefined, {pluginNotices, maintenance});
		bot.servers.set(DEFAULT, "one");
		bot.servers.set(OTHER, "one");
		const publish = () => relay.pluginNotice(world.instances[0], key, "Completed", active);
		const sending = publish();
		world.config = {...world.config, pluginNotices: {}};
		await sending;
		expect(bot.sent).toHaveLength(0);
		world.config = {...world.config, pluginNotices};
		await publish();
		expect(bot.sent).toEqual([{channelId: OTHER, message: "[Nauvis] Completed"}]);
	});
});

describe("Relay: game to Discord", () => {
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

	it.each(["off", "rerouted"])("invalidates a pending Discord item post after a change to %s", async change => {
		const {relay, bot, cluster, world} = setup();
		vi.spyOn(cluster, "itemNames").mockResolvedValue(new Map());
		const sender: RelayBot = bot;
		const send = vi.spyOn(sender, "send");
		await relay.chat(world.instances[0], 100, "\\[item=iron-plate\\] \\[gps=1,2\\]");
		const current = send.mock.calls[0][3];
		expect(current?.()).toBe(true);
		if (change === "off") {
			world.config.pingMode = "off";
		} else {
			world.config.defaultChannel = OTHER;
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
			world.config.defaultChannel = OTHER;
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

const gameNotices = ["DEATH", "ACHIEVEMENT", "ROCKET", "RESEARCH"] as const;

describe("Relay: maintenance routing", () => {
	const custom = "333333333333333333";
	const game = {...instance(1, "Nauvis"), maintenance: custom};
	const maintenance = {
		defaultChannel: OTHER,
		selected: {...mapNotices(item => item.maintenance), JOIN: true, KICK: true},
	};

	it("keeps chat, arrival, departure and status on their existing shared format", async () => {
		const {bot, relay} = setup([game], {template: "**{instance_name}** | {content}"});
		await relay.chat(game, 100, "hello");
		await relay.chat(game, 100, "joined", "JOIN");
		await relay.chat(game, 100, "left", "LEAVE");
		relay.instanceStatusChanged(game, "starting", "running");
		await settle();
		expect(bot.sent.map(row => row.message)).toEqual([
			"**Nauvis** | hello", "**Nauvis** | joined", "**Nauvis** | left", "**Nauvis** | **INSTANCE STARTED**",
		]);
	});

	it("isolates notice formats, leaving routes, disabled events, player chat and attachments intact", async () => {
		const {relay, bot, world} = setup([game], {
			maintenance, template: "Shared {content}",
			templates: {
				CHAT: "{user} says {content}",
				JOIN: "**{content}**", LEAVE: "_{content}_", INSTANCE: "Status {content}",
				HOST: "{host_name} | {content}", RESEARCH: "[{instance_name}] **{content}**",
				AUTOSAVE: "Save {content}", KICK: "invalid",
			},
		});
		bot.servers = new Map([[DEFAULT, "s"], [custom, "s"], [OTHER, "s"]]);
		const send = vi.spyOn(bot, "send");
		await relay.chat(game, 100, "**`Ada`**: hello");
		await relay.chat(game, 100, "**`Ada`** joined", "JOIN");
		await relay.chat(game, 100, "**`Ada`** left", "LEAVE");
		await relay.chat(game, 100, "kick", "KICK");
		await relay.chat(game, 100, "quiet", "AUTOSAVE");
		relay.instanceStatusChanged(game, "starting", "running");
		await settle();
		relay.hostEvent("Host A", "connect");
		await settle();
		expect(bot.sent).toEqual([
			{channelId: DEFAULT, message: "Ada says hello"},
			{channelId: custom, message: "**`Ada` joined**"},
			{channelId: DEFAULT, message: "_**`Ada`** left_"},
			{channelId: custom, message: "Shared kick"},
			{channelId: custom, message: "Status **INSTANCE Nauvis STARTED**"},
			{channelId: OTHER, message: "Host A | **HOST CONNECTED**"},
		]);
		const card = {researchIcon: "png"};
		await relay.chat(game, 100, "Logistics", "RESEARCH", card);
		expect(send).toHaveBeenLastCalledWith(DEFAULT, "[Nauvis] **Logistics**", card, undefined);
		world.config = {...world.config, templates: {RESEARCH: null}};
		await relay.chat(game, 100, "Logistics", "RESEARCH", card);
		expect(send).toHaveBeenLastCalledWith(DEFAULT, "Shared Logistics", card, undefined);
	});

	it.each(gameNotices)("routes %s to chat until explicitly moved", async kind => {
		const {bot, relay, world} = setup([game], {maintenance});
		bot.servers = new Map([[DEFAULT, "s"], [custom, "s"]]);
		const send = vi.spyOn(bot, "send");
		const card = kind === "ACHIEVEMENT" ? {title: "Getting on track"} : undefined;
		await relay.chat(game, 1, "first", kind, card);
		expect(send).toHaveBeenLastCalledWith(DEFAULT, "[Nauvis] first", card, undefined);
		const selected = {...maintenance.selected, [kind]: true};
		world.config = {...world.config, maintenance: {...maintenance, selected}};
		await relay.chat(game, 2, "second", kind, card);
		expect(send).toHaveBeenLastCalledWith(custom, "[Nauvis] second", card, expect.any(Function));
		await relay.chat({...game, channel: "off"}, 3, "quiet", kind, card);
		expect(send).toHaveBeenCalledTimes(2);
	});

	it.each([
		["moved to another channel", {defaultChannel: OTHER, selected: mapNotices(() => true)}],
		["turned off", null],
	])("drops an alert when its maintenance channel is %s while Discord checks permissions", async (_, next) => {
		const {bot, relay, world} = setup([{...game, maintenance: undefined}], {
			maintenance: {defaultChannel: custom, selected: mapNotices(() => true)},
		});
		bot.servers = new Map([[DEFAULT, "s"], [custom, "s"], [OTHER, "s"]]);
		const open: (boolean | undefined)[] = [];
		vi.spyOn(bot, "send").mockImplementation(async (_channel, _message, _card, current) => {
			open.push(current?.());
			world.config = {...world.config, maintenance: next};
			relay.channelsChanged();
			open.push(current?.());
			return {sent: 0};
		});
		await relay.chat({...game, maintenance: undefined}, 1, "saved", "ROCKET");
		expect(open).toEqual([true, false]);
	});

	it("routes selected events exactly once, keeps regular chat and honors the master switches", async () => {
		const {bot, relay, world} = setup([game], {maintenance});
		bot.servers = new Map([[DEFAULT, "s"], [custom, "s"], [OTHER, "s"]]);
		await relay.chat(game, 1, "chat");
		await relay.chat(game, 2, "join", "JOIN");
		await relay.chat(game, 3, "leave", "LEAVE");
		await relay.chat(game, 4, "kick", "KICK");
		await relay.chat(game, 5, "quiet", "AUTOSAVE");
		world.config = {...world.config, notices: {...world.config.notices, AUTOSAVE: true}};
		await relay.chat(game, 6, "save", "AUTOSAVE");
		relay.instanceStatusChanged(game, "starting", "running");
		await settle();
		relay.hostEvent("Host A", "connect");
		await settle();
		expect(bot.sent).toEqual([
			{channelId: DEFAULT, message: "[Nauvis] chat"},
			{channelId: custom, message: "[Nauvis] join"},
			{channelId: DEFAULT, message: "[Nauvis] leave"},
			{channelId: custom, message: "[Nauvis] kick"},
			{channelId: custom, message: "[Nauvis] save"},
			{channelId: custom, message: "[Nauvis] **INSTANCE STARTED**"},
			{channelId: OTHER, message: "[Host A] **HOST CONNECTED**"},
		]);
		await relay.receive({channelId: custom, authorName: "Ada", content: "private"});
		expect(world.printed).toEqual([]);
	});

	it.each(["default", "instance", "disabled", "deselected", "opt-out", "deleted", "unrelated"])(
		"rechecks the route after a pending Discord lookup (%s)", async change => {
			const inherited = instance(1, "Nauvis");
			const {bot, relay, world} = setup([inherited], {maintenance});
			bot.servers = new Map([[DEFAULT, "s"], [OTHER, "s"], [custom, "s"]]);
			// The fake inspector resolves asynchronously. Change settings before its first answer.
			const pending = relay.chat(inherited, 1, "join", "JOIN");
			expect(bot.inspected).toContain(DEFAULT);
			if (change === "default") {
				world.config = {...world.config, maintenance: {...maintenance, defaultChannel: custom}};
			} else if (change === "instance") {
				world.instances = [{...inherited, maintenance: custom}];
			} else if (change === "disabled") {
				world.config = {...world.config, notices: {...notices, JOIN: false}};
			} else if (change === "deselected") {
				const selected = {...maintenance.selected, JOIN: false};
				world.config = {...world.config, maintenance: {...maintenance, selected}};
			} else if (change === "opt-out") {
				world.instances = [{...inherited, channel: "off"}];
			} else if (change === "deleted") {
				world.instances = [];
			} else {
				world.instances.push(instance(2, "Fulgora"));
			}
			if (change === "disabled" || change === "deselected") {
				relay.noticesChanged();
			} else {
				relay.channelsChanged();
			}
			await pending;
			expect(bot.sent.map(line => line.channelId)).toEqual(change === "unrelated" ? [OTHER] : []);
			await settle();
		},
	);

	it("checks only the active host destination even when there are no instances", async () => {
		const selected = {...maintenance.selected, HOST: false};
		const {bot, relay, world, logged} = setup([], {maintenance: {...maintenance, selected}});
		bot.access = {label: "private", problems: ["missing access"]};
		await relay.start();
		await settle();
		expect(bot.inspected).toEqual([DEFAULT]);
		expect(logged("warn").join(" ")).not.toContain(OTHER);

		world.config = {...world.config, maintenance};
		relay.noticesChanged();
		await settle();
		expect(bot.inspected).toEqual([DEFAULT, OTHER]);
		expect(logged("warn").at(-1)).toContain("host maintenance");

		world.config = {...world.config, notices: {...notices, HOST: false}};
		relay.noticesChanged();
		await settle();
		expect(bot.inspected).toEqual([DEFAULT, OTHER]);
		expect(bot.calls).toEqual(["connect token-one", "listen false"]);
	});

	it("refreshes access only for enabled maintenance uses, preserving chat and the gateway", async () => {
		const selected = {...maintenance.selected, JOIN: false, KICK: false, INSTANCE: false};
		const {bot, relay, world} = setup([game], {maintenance: {...maintenance, selected}});
		await relay.start();
		await settle();
		// Only HOST and disabled AUTOSAVE use maintenance. The game's custom channel is unused.
		expect(bot.inspected.splice(0)).toEqual([DEFAULT, OTHER]);

		world.config = {...world.config, notices: {...notices, AUTOSAVE: true}};
		relay.noticesChanged();
		relay.noticesChanged();
		await settle();
		expect(bot.inspected.splice(0)).toEqual([DEFAULT, custom, OTHER]);

		world.config = {...world.config, maintenance: {...maintenance, selected: {...selected, AUTOSAVE: false}}};
		relay.noticesChanged();
		await settle();
		expect(bot.inspected).toEqual([DEFAULT, OTHER]);
		expect(bot.calls).toEqual(["connect token-one", "listen true"]);
	});

	it("drops a host notice when its route changes during verification", async () => {
		const {bot, world, relay} = setup([], {maintenance});
		bot.servers = new Map([[DEFAULT, "s"], [OTHER, "s"]]);
		relay.hostEvent("Host A", "connect");
		expect(bot.inspected).toEqual([DEFAULT]);
		const selected = {...maintenance.selected, HOST: false};
		world.config = {...world.config, maintenance: {...maintenance, selected}};
		relay.noticesChanged();
		await settle();
		expect(bot.sent).toEqual([]);
	});

	it("discards a late warning for a maintenance channel that is no longer used", async () => {
		const {bot, world, relay, logged} = setup([], {maintenance});
		const inspect = bot.inspector();
		vi.spyOn(bot, "inspector").mockReturnValue(async id => {
			if (id !== OTHER) { return inspect(id); }
			const selected = {...maintenance.selected, HOST: false};
			world.config = {...world.config, maintenance: {...maintenance, selected}};
			relay.noticesChanged();
			return {label: "old destination", problems: ["missing access"]};
		});
		await relay.start();
		await settle();
		expect(bot.inspected).toEqual([DEFAULT]);
		expect(logged("warn")).toEqual([]);
		expect(logged("verbose").join(" ")).toContain("host notices");
	});

	it("inherits the default, then returns to regular chat when separate routing is disabled", async () => {
		const inherited = instance(1, "Nauvis");
		const {bot, relay, world} = setup([inherited], {maintenance});
		bot.servers = new Map([[DEFAULT, "s"], [OTHER, "s"]]);
		await relay.chat(inherited, 1, "join", "JOIN");
		world.config = {...world.config, maintenance: null};
		relay.channelsChanged();
		await relay.chat(inherited, 2, "join", "JOIN");
		expect(bot.sent.map(line => line.channelId)).toEqual([OTHER, DEFAULT]);
	});

	it("does not leak notices into chat or across servers if the destination cannot be used", async () => {
		const {bot, relay} = setup([game], {maintenance});
		bot.servers = new Map([[DEFAULT, "s"], [custom, "another"]]);
		await relay.chat(game, 1, "wrong server", "JOIN");
		await relay.chat({...game, maintenance: null}, 2, "unknown server", "KICK");
		await relay.chat({...game, channel: "off"}, 3, "off", "JOIN");
		await relay.chat({...game, maintenance: DEFAULT}, 4, "same channel", "KICK");
		expect(bot.sent).toEqual([]);
	});
});

describe("Relay: notices", () => {
	it("reads settings once per ordinary event, even when rebuilding the directory", async () => {
		const {cluster, relay, bot} = setup();
		const config = vi.spyOn(cluster, "config");
		const game = instance(1, "Nauvis");
		relay.hostEvent("Host A", "connect");
		relay.instanceStatusChanged(game, "starting", "running");
		await relay.chat(game, 1, "hello");
		await relay.chat(game, 2, "joined", "JOIN");
		await settle();
		expect(bot.sent).toHaveLength(4);
		expect(config).toHaveBeenCalledTimes(4);
	});

	it.each(["HOST", "INSTANCE"])("keeps one %s timestamp across a slow first send", async kind => {
		const {relay, bot} = setup(undefined, {
			maintenance: {defaultChannel: OTHER, selected: mapNotices(() => true), both: {HOST: true, INSTANCE: true}},
			template: "{datetime} {content}",
		});
		bot.servers.set(DEFAULT, "guild");
		bot.servers.set(OTHER, "guild");
		if (kind === "HOST") {
			relay.hostEvent("Host A", "close");
		} else {
			relay.instanceStatusChanged(instance(1, "Nauvis"), "stopping", "stopped");
		}
		vi.setSystemTime(Date.now() + 5000);
		await settle();
		expect(bot.sent).toHaveLength(2);
		expect(bot.sent[1].message).toBe(bot.sent[0].message);
	});

	it("uses the event time, host or instance name and message template on live notices", async () => {
		vi.setSystemTime(new Date("2026-12-13T20:11:20Z"));
		const {bot, relay} = setup(undefined, {template: "{utctime:T} - **{instance_name}** · {content} {datetime:R}"});
		relay.hostEvent("Host A", "close");
		relay.instanceStatusChanged(instance(1, "Nauvis"), "stopping", "stopped");
		await settle();
		const seconds = Math.floor(Date.now() / 1000);
		expect(bot.sent.map(line => line.message)).toEqual([
			`20:11:20 - **Host A** · **HOST DISCONNECTED** <t:${seconds}:R>`,
			`20:11:20 - **Nauvis** · **INSTANCE STOPPED** <t:${seconds}:R>`,
		]);
	});

	it.each(["JOIN", "LEAVE", "KICK", "AUTOSAVE", ...gameNotices] as const)(
		"filters %s live, independently of chat", async kind => {
			const {bot, relay, world} = setup();
			const game = instance(1, "Nauvis");
			const other = kind === "JOIN" ? "KICK" : "JOIN";
			world.config = {...world.config, notices: {...world.config.notices, [kind]: false}};
			await relay.chat(game, 1, "muted", kind);
			await relay.chat(game, 2, "hello", "CHAT");
			await relay.chat(game, 3, "another event", other);
			world.config = {...world.config, notices: {...world.config.notices, [kind]: true}};
			await relay.chat(game, 4, "enabled", kind);
			expect(bot.sent.map(line => line.message)).toEqual([
				"[Nauvis] hello", "[Nauvis] another event", "[Nauvis] enabled",
			]);
		});

	it("posts that an instance started where its chat goes", async () => {
		const vulcanus = instance(2, "Vulcanus", OTHER);
		const {bot, relay} = setup([vulcanus]);

		relay.instanceStatusChanged(vulcanus, "starting", "running");
		await settle();

		expect(bot.sent).toEqual([{channelId: OTHER, message: "[Vulcanus] **INSTANCE STARTED**"}]);
	});

	it("posts nothing about instances while their notices are off", async () => {
		const {bot, relay} = setup(undefined, {notices: {...notices, INSTANCE: false}});

		relay.instanceStatusChanged(instance(1, "Nauvis"), "starting", "running");
		await settle();

		expect(bot.sent).toEqual([]);
	});

	it("posts that a host connected to the default channel, and nothing for a dropped connection", async () => {
		const {bot, relay} = setup();

		relay.hostEvent("Host A", "connect");
		relay.hostEvent("Host A", "drop");
		await settle();

		expect(bot.sent).toEqual([{channelId: DEFAULT, message: "[Host A] **HOST CONNECTED**"}]);
	});

	it("posts nothing about hosts while their notices are off", async () => {
		const {bot, relay} = setup(undefined, {notices: {...notices, HOST: false}});

		relay.hostEvent("Host A", "connect");
		await settle();

		expect(bot.sent).toEqual([]);
	});
});

describe("Relay: Discord to game", () => {
	const message = (channelId: string, content = "hello") => ({channelId, authorName: "Ada", content});

	it("prints a line in every running instance that uses the channel", async () => {
		const {relay, world} = setup([
			instance(1, "Nauvis"), instance(2, "Vulcanus", OTHER), instance(3, "Gleba", DEFAULT),
			instance(4, "Fulgora", DEFAULT, false), instance(5, "Aquilo", "off"),
		]);

		await relay.receive(message(DEFAULT));

		expect(world.printed).toEqual([
			{instanceId: 1, authorName: "Ada", message: "hello"},
			{instanceId: 3, authorName: "Ada", message: "hello"},
		]);
	});

	it("still prints on the next instance when the first one is unreachable", async () => {
		const {relay, cluster, world} = setup([instance(1, "Nauvis"), instance(2, "Gleba")]);
		vi.spyOn(cluster, "print").mockRejectedValueOnce(new Error("offline"));

		await relay.receive(message(DEFAULT));

		expect(world.printed).toEqual([{instanceId: 2, authorName: "Ada", message: "hello"}]);
	});

	it("prints nothing for a channel no instance uses", async () => {
		const {relay, world} = setup();

		await relay.receive(message("333333333333333333"));

		expect(world.printed).toEqual([]);
	});

	it("prints five lines at once and drops the rest, and says so once", async () => {
		const {relay, world, logged} = setup();

		for (let line = 0; line < 8; line++) { await relay.receive(message(DEFAULT, `line ${line}`)); }

		expect(world.printed).toHaveLength(5);
		expect(logged("warn").filter(text => text.includes("Rate limiting"))).toHaveLength(1);
	});

	it("reports an unreachable instance once without repeating the failed message", async () => {
		const {relay, world, logged} = setup();
		world.printError = new Error("instance is stopping, rejected: private line");

		await relay.receive(message(DEFAULT, "private line"));
		await relay.receive(message(DEFAULT, "private line"));

		expect(logged("error").join(" ")).not.toContain("private line");
		expect(logged("error").filter(text => text.includes("Failed to relay Discord chat to Nauvis"))).toHaveLength(1);
	});

	it("says it again when an instance cannot be reached after it took a line", async () => {
		const {relay, world, logged} = setup();
		const failures = () => logged("error").filter(text => text.includes("Failed to relay Discord chat to Nauvis"));

		world.printError = new Error("instance is stopping");
		await relay.receive(message(DEFAULT));
		world.printError = null;
		await relay.receive(message(DEFAULT));
		expect(world.printed).toHaveLength(1);
		world.printError = new Error("instance is stopping");
		await relay.receive(message(DEFAULT));
		await relay.receive(message(DEFAULT));

		expect(failures()).toHaveLength(2);
	});

	it("follows a channel that was changed", async () => {
		const {relay, world} = setup();

		await relay.receive(message(OTHER));
		world.instances = [instance(1, "Nauvis", OTHER)];
		relay.channelsChanged();
		await relay.receive(message(OTHER));

		expect(world.printed).toHaveLength(1);
	});

	it("stops printing in an instance that stopped", async () => {
		const {relay, world} = setup();

		world.instances = [instance(1, "Nauvis", "", false)];
		relay.instanceStatusChanged(world.instances[0]!, "running", "stopped");
		await relay.receive(message(DEFAULT));

		expect(world.printed).toEqual([]);
	});
});

describe("Relay: the connection", () => {
	it("recovers server icons after a transient startup check without probing on chat", async () => {
		const {bot, cluster, relay, world} = setup();
		bot.access = {label: DEFAULT, problems: ["temporarily offline"], unasked: true};
		vi.spyOn(cluster, "emoji").mockImplementation((_instance, _category, _id, serverId) => ({
			id: DEFAULT, name: serverId ?? "app",
		}));
		await relay.start();
		await settle();
		bot.access = {label: "#chat", problems: []};
		bot.servers.set(DEFAULT, "alpha");
		const send = () => relay.chat(world.instances[0], 100, "\\[item=iron-plate\\]");
		await send();
		await vi.advanceTimersByTimeAsync(29_999);
		expect(bot.inspected).toEqual([DEFAULT]);
		expect(cluster.refreshServerIcons).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await send();
		await vi.advanceTimersByTimeAsync(20 * 60_000);
		expect(bot.sent.map(line => line.message)).toEqual([
			`[Nauvis] <:app:${DEFAULT}> Iron plate`, `[Nauvis] <:alpha:${DEFAULT}> Iron plate`,
		]);
		expect(bot.inspected).toEqual([DEFAULT, DEFAULT]);
		expect(cluster.refreshServerIcons).toHaveBeenCalledOnce();
	});

	it("backs off transient channel checks and cancels retries on shutdown", async () => {
		const {bot, relay} = setup();
		bot.access = {label: DEFAULT, problems: ["temporarily offline"], unasked: true};
		await relay.start();
		await vi.advanceTimersByTimeAsync(89_999);
		expect(bot.inspected).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(bot.inspected).toHaveLength(3);
		await relay.shutdown();
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(bot.inspected).toHaveLength(3);
	});

	it("does not retry a definitive channel refusal or a late answer after shutdown", async () => {
		const {bot, relay} = setup();
		bot.access = {label: DEFAULT, problems: ["missing access"]};
		await relay.start();
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(bot.inspected).toEqual([DEFAULT]);
		const pending = Promise.withResolvers<ChannelAccess>();
		const inspect = vi.fn(() => pending.promise);
		vi.spyOn(bot, "inspector").mockReturnValue(inspect);
		relay.channelsChanged();
		await settle();
		await relay.shutdown();
		pending.resolve({label: DEFAULT, problems: ["offline"], unasked: true});
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(inspect).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("refreshes registered routes independently when one server fails", async () => {
		const channels = [DEFAULT, OTHER, "333333333333333333"];
		const bot = new FakeBot();
		bot.servers = new Map([[DEFAULT, "alpha"], [OTHER, "beta"], [channels[2], "unregistered"]]);
		vi.spyOn(DiscordBot.prototype, "connect").mockResolvedValue(true);
		vi.spyOn(DiscordBot.prototype, "listen").mockResolvedValue(true);
		vi.spyOn(DiscordBot.prototype, "inspector").mockReturnValue(bot.inspector());
		vi.spyOn(DiscordBot.prototype, "emojiSession").mockReturnValue({
			generation: Symbol("session"), applicationId: DEFAULT, list: vi.fn(), create: vi.fn(),
		});
		vi.spyOn(IconSync.prototype, "registeredServers").mockResolvedValue(["alpha", "unused", "beta"]);
		const scan = vi.spyOn(IconSync.prototype, "scan").mockImplementation(async (_targets, serverId) => {
			if (serverId === "alpha") { throw new Error("inventory failure"); }
			return [];
		});
		try {
			const {hooks, logger} = await startController({
				instances: channels.map((channel, id) => ({id, settings: {[INSTANCE_CHANNEL]: channel}})),
			});
			await vi.advanceTimersByTimeAsync(2001);
			expect(scan.mock.calls).toEqual([[[0, 1, 2], undefined], [[0], "alpha"], [[1], "beta"]]);
			expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Could not refresh item icons"));
			expect(logger.warn.mock.calls.flat().join(" ")).toContain("inventory failure");
			await hooks.shutdown.invoke();
			expect(hooks.shutdown.detach).toHaveBeenCalledOnce();
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.restoreAllMocks();
		}
	});

	it("scans icons as soon as slow authentication finishes, without waiting for the gateway", async () => {
		const {bot, cluster, relay} = setup();
		const scan = vi.fn(async () => {});
		const stop = new AbortController();
		const watcher = watchIcons(scan, vi.fn(), stop.signal);
		cluster.refreshIcons = watcher.connected;
		const auth = Promise.withResolvers<boolean>();
		const gateway = Promise.withResolvers<boolean>();
		vi.spyOn(bot, "connect").mockReturnValueOnce(auth.promise);
		vi.spyOn(bot, "listen").mockReturnValueOnce(gateway.promise);
		const started = relay.start();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(scan).not.toHaveBeenCalled();
		watcher.changed();
		auth.resolve(true);
		await vi.advanceTimersByTimeAsync(1);
		expect(scan).toHaveBeenCalledOnce();
		gateway.resolve(true);
		await started;
		await vi.advanceTimersByTimeAsync(2000);
		expect(scan).toHaveBeenCalledOnce();
		stop.abort();
	});

	it("refreshes on successful retries and token rotation, not failed logins or gateway-only retries", async () => {
		const {bot, cluster, relay, world} = setup();
		bot.status = UNREACHABLE;
		bot.connects = [false, true];
		await relay.start();
		expect(cluster.refreshIcons).not.toHaveBeenCalled();
		bot.status = CONNECTED;
		await vi.advanceTimersByTimeAsync(30_000);
		expect(cluster.refreshIcons).toHaveBeenCalledOnce();
		relay.gatewayLost();
		await settle();
		expect(cluster.refreshIcons).toHaveBeenCalledOnce();
		world.config = {...world.config, token: "token-two"};
		relay.tokenChanged();
		await settle();
		expect(cluster.refreshIcons).toHaveBeenCalledTimes(2);
	});

	it("connects with the stored token, opens the gateway and checks every channel in use", async () => {
		const {bot, relay, logged} = setup([instance(1, "Nauvis"), instance(2, "Vulcanus", OTHER)]);

		await relay.start();
		await settle();

		expect(bot.calls).toEqual(["connect token-one", "listen true"]);
		expect(bot.inspected).toEqual([DEFAULT, OTHER]);
		expect(logged("verbose").some(text => text.includes("the bot can read and send"))).toBe(true);
	});

	it("holds no gateway open while no instance has a channel", async () => {
		const {bot, relay} = setup([instance(1, "Nauvis", "off")]);

		await relay.start();

		expect(bot.calls).toEqual(["connect token-one", "listen false"]);
	});

	it("asks Discord again after 30 seconds when it could not be reached, then after twice as long", async () => {
		const {bot, relay} = setup();
		bot.status = UNREACHABLE;
		bot.connects = [false];

		await relay.start();
		expect(bot.count("connect token-one")).toBe(1);

		await vi.advanceTimersByTimeAsync(29_999);
		expect(bot.count("connect token-one")).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(bot.count("connect token-one")).toBe(2);

		await vi.advanceTimersByTimeAsync(59_999);
		expect(bot.count("connect token-one")).toBe(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(bot.count("connect token-one")).toBe(3);
	});

	it("does not ask again with a token Discord refused", async () => {
		const {bot, relay} = setup();
		bot.status = REFUSED;
		bot.connects = [false];

		await relay.start();
		await vi.advanceTimersByTimeAsync(3_600_000);

		expect(bot.count("connect token-one")).toBe(1);
	});

	it("asks for a gateway that would not open again, and stops once it is open", async () => {
		const {bot, relay} = setup();
		bot.listens = [false, false, true];

		await relay.start();
		expect(bot.count("listen true")).toBe(1);

		await vi.advanceTimersByTimeAsync(30_000);
		expect(bot.count("listen true")).toBe(2);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(bot.count("listen true")).toBe(3);

		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(bot.count("listen true")).toBe(3);
	});

	it("does not ask again for a gateway that needs the Message Content intent", async () => {
		const {bot, relay} = setup();
		bot.status = NO_INTENT;
		bot.listens = [false];

		await relay.start();
		await vi.advanceTimersByTimeAsync(3_600_000);

		expect(bot.count("listen true")).toBe(1);
	});

	it("opens the gateway when the dashboard asks and the intent was turned on", async () => {
		const {bot, relay} = setup();
		bot.status = NO_INTENT;
		bot.listens = [false, true];
		await relay.start();

		bot.intentChanged = true;
		bot.status = CONNECTED;

		expect(await relay.botStatus()).toBe(CONNECTED);
		expect(bot.count("listen true")).toBe(2);
	});

	it("only answers the dashboard while the intent is as it was", async () => {
		const {bot, relay} = setup();
		await relay.start();

		await relay.botStatus();

		expect(bot.count("listen true")).toBe(1);
	});

	it("asks for the gateway again when Discord closed it for good", async () => {
		const {bot, relay} = setup();
		await relay.start();

		relay.gatewayLost();
		await settle();

		expect(bot.count("listen true")).toBe(2);
	});

	it("connects with another token when it is stored, and checks the channels again", async () => {
		const {bot, relay, world} = setup();
		await relay.start();
		await settle();

		world.config = {...world.config, token: "token-two"};
		relay.tokenChanged();
		await settle();

		expect(bot.calls).toEqual([
			"connect token-one", "listen true", "markConnecting", "connect token-two", "listen true",
		]);
		expect(bot.inspected).toEqual([DEFAULT, DEFAULT]);
	});

	it("opens and closes the gateway independently of outbound chat", async () => {
		const {bot, relay, world} = setup(undefined, {toGame: false});
		await relay.start();
		expect(bot.calls.at(-1)).toBe("listen false");
		await relay.chat(world.instances[0], 123, "hello");
		expect(bot.sent).toHaveLength(1);
		for (const toGame of [true, false]) {
			world.config = {...world.config, toGame, toDiscord: false};
			relay.channelsChanged();
			await settle();
			expect(bot.calls.at(-1)).toBe(`listen ${toGame}`);
		}
	});

	it("opens or closes the gateway to match when channels change", async () => {
		const {bot, relay, world} = setup();
		await relay.start();

		world.instances = [instance(1, "Nauvis", "off")];
		relay.channelsChanged();
		await settle();

		expect(bot.calls.at(-1)).toBe("listen false");
	});

	it("treats an instance that was created or deleted as a change of channels", async () => {
		const {bot, relay, world} = setup([]);
		await relay.start();
		expect(bot.calls.at(-1)).toBe("listen false");

		world.instances = [instance(1, "Nauvis")];
		relay.instanceStatusChanged(world.instances[0]!, undefined, "unassigned");
		await settle();
		expect(bot.calls.at(-1)).toBe("listen true");

		world.instances = [];
		relay.instanceStatusChanged(instance(1, "Nauvis"), "stopped", "deleted");
		await settle();
		expect(bot.calls.at(-1)).toBe("listen false");
	});

	it("tries nothing again once the controller shuts down", async () => {
		const {bot, relay} = setup();
		bot.status = UNREACHABLE;
		bot.connects = [false];
		await relay.start();

		await relay.shutdown();
		relay.gatewayLost();
		await vi.advanceTimersByTimeAsync(3_600_000);

		expect(bot.calls).toEqual(["connect token-one", "close"]);
	});

	it("asks for no gateway again once the controller shuts down", async () => {
		const {bot, relay} = setup();
		bot.listens = [false];
		await relay.start();

		await relay.shutdown();
		await vi.advanceTimersByTimeAsync(3_600_000);

		expect(bot.calls).toEqual(["connect token-one", "listen true", "close"]);
	});
});

// discord.js can throw before it asks Discord anything, for example when the controller's environment
// has a SHARDS or SHARD_COUNT that it cannot use. Trying again does not cure that one, but sending still works.
describe("Relay: a gateway that fails with an unexpected error", () => {
	const crash = new Error("no client could be made");

	/** A relay that runs, with an attempt to open the gateway that has no answer yet. */
	async function duringAttempt() {
		const {bot, relay} = setup();
		await relay.start();
		await settle();
		const attempt = Promise.withResolvers<boolean>();
		const listen = vi.spyOn(bot, "listen").mockReturnValueOnce(attempt.promise);
		relay.gatewayLost();
		await settle();
		return {relay, attempt, listen};
	}

	it("starts, sends and checks channels, and receives as soon as the gateway opens", async () => {
		const {cluster, logger, world} = setup();
		const posted: string[] = [];
		const gateway = {on: vi.fn(), login: vi.fn(async () => {}), destroy: async () => {}};
		const makeGateway = vi.fn(() => gateway).mockImplementationOnce(() => { throw crash; });
		const asked: string[] = [];
		const bot = new DiscordBot(logger, async () => {}, () => {}, {
			rest: () => ({
				get: async route => {
					asked.push(route);
					return {id: "42", username: "FactoBot"};
				},
				post: async route => { posted.push(route); },
			}),
			gateway: makeGateway,
		});
		const relay = new Relay(bot, cluster, logger);

		await relay.start();
		await settle();
		await relay.chat(world.instances[0], 100, "hello");
		expect(posted).toEqual([`/channels/${DEFAULT}/messages`]);
		expect(asked).toContain(`/channels/${DEFAULT}`);
		expect(bot.status.inbound).toBe("down");

		await vi.advanceTimersByTimeAsync(30_000);
		expect(bot.status.inbound).toBe("listening");
		await relay.shutdown();
	});

	it.each<[string, number, (relay: Relay) => void]>([
		["another token is stored", 1, relay => relay.tokenChanged()],
		["a channel changes", 0, relay => relay.channelsChanged()],
		["Discord closes the gateway", 0, relay => relay.gatewayLost()],
	])("is asked for again after 30 seconds, then after twice as long, when %s", async (_when, logins, happens) => {
		const {bot, relay} = setup();
		await relay.start();
		await settle();
		bot.listens = [crash, crash, true];
		bot.calls.length = 0;
		const attempts = () => bot.count("listen true");

		happens(relay);
		await vi.advanceTimersByTimeAsync(29_999);
		expect(attempts()).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(attempts()).toBe(2);
		await vi.advanceTimersByTimeAsync(59_999);
		expect(attempts()).toBe(2);
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(attempts()).toBe(3);
		// The login was fine, so only the gateway is asked for again.
		expect(bot.count("connect token-one")).toBe(logins);
	});

	it("is logged once, however often it comes back, with what works and where it happened", async () => {
		const {bot, relay, logged} = setup();
		// discord.js makes a new error each time.
		const listen = vi.spyOn(bot, "listen").mockImplementation(async () => { throw new Error("no client"); });

		await relay.start();
		await vi.advanceTimersByTimeAsync(24 * 3_600_000);

		expect(listen.mock.calls.length).toBeGreaterThan(90);
		expect(logged("error")).toHaveLength(1);
		const [line] = logged("error");
		expect(line).toContain("Messages and commands from Discord do not reach the game");
		expect(line).toContain("Sending to Discord still works");
		expect(line).toContain("Trying again until it works");
		expect(line).toMatch(/Reason:\nError: no client\n\s+at /);
	});

	it("is logged again when it comes back after the gateway worked", async () => {
		const {bot, relay, logged} = setup();
		bot.listens = [crash, true, crash];
		await relay.start();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(logged("error")).toHaveLength(1);

		relay.gatewayLost();
		await settle();

		expect(logged("error")).toHaveLength(2);
	});

	it("is logged again for a new token, because the new bot can fail the same way", async () => {
		const {bot, relay, logged} = setup();
		bot.listens = [crash, crash];
		await relay.start();
		expect(logged("error")).toHaveLength(1);

		relay.tokenChanged();
		await settle();

		expect(logged("error")).toHaveLength(2);
	});

	it("is logged again when the next attempt fails with a different error", async () => {
		const {bot, relay, logged} = setup();
		const other = new Error("out of memory");
		bot.listens = [crash, other];

		await relay.start();
		await vi.advanceTimersByTimeAsync(3_600_000);

		expect(logged("error")).toEqual([
			expect.stringContaining(crash.stack!), expect.stringContaining(other.stack!),
		]);
	});

	it("does not promise another attempt while the Message Content intent is missing", async () => {
		const {bot, relay, logged} = setup();
		bot.status = NO_INTENT;
		bot.listens = [crash];

		await relay.start();
		await vi.advanceTimersByTimeAsync(3_600_000);

		expect(bot.count("listen true")).toBe(1);
		expect(logged("error")).toEqual([expect.stringContaining(crash.stack!)]);
		expect(logged("error")[0]).not.toContain("Trying again");
	});

	it("is followed by another attempt for commands, also while the Message Content intent is missing", async () => {
		const {bot, relay, logged} = setup(undefined, {commands: true});
		bot.status = NO_INTENT;
		bot.listens = [crash, true];

		await relay.start();
		await vi.advanceTimersByTimeAsync(30_000);

		expect(bot.count("listen true with commands")).toBe(2);
		expect(logged("error")).toEqual([expect.stringContaining("Trying again until it works")]);
	});

	it("still tells the dashboard how the bot stands", async () => {
		const {bot, relay} = setup();
		await relay.start();
		bot.intentChanged = true;
		bot.listens = [crash];

		expect(await relay.botStatus()).toBe(CONNECTED);
	});

	it("is not asked for again when the controller shuts down during the attempt", async () => {
		const {relay, attempt, listen} = await duringAttempt();

		await relay.shutdown();
		attempt.reject(crash);
		await vi.advanceTimersByTimeAsync(3_600_000);

		expect(listen).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each<[string, (relay: Relay) => void]>([
		["token", relay => relay.tokenChanged()],
		["channel", relay => relay.channelsChanged()],
	])("is not asked for again once another %s replaced the attempt", async (_what, replace) => {
		const {relay, attempt, listen} = await duringAttempt();

		replace(relay);
		attempt.reject(crash);
		await vi.advanceTimersByTimeAsync(3_600_000);

		expect(listen).toHaveBeenCalledTimes(2);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("is not asked for again with a token that Discord refused", async () => {
		const {bot, relay, world} = setup();
		bot.listens = [crash];
		await relay.start();

		world.config = {...world.config, token: "token-two"};
		bot.connects = [false];
		bot.status = REFUSED;
		relay.tokenChanged();
		await vi.advanceTimersByTimeAsync(3_600_000);

		expect(bot.calls).toEqual(["connect token-one", "listen true", "markConnecting", "connect token-two"]);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("Relay: what is wrong with the settings", () => {
	it("names a template without {content} and an invite that is no link, each once", async () => {
		const {relay, logged} = setup(undefined, {template: "[{instance_name}]", invite: "not a link"});

		await relay.start();
		relay.settingsChanged();

		const warnings = logged("warn");
		expect(warnings.filter(text => text.includes("chat_relay.message_template"))).toHaveLength(1);
		expect(warnings.filter(text => text.includes("chat_relay.discord_invite"))).toHaveLength(1);
	});

	it("reports invalid overrides in player chat then notice order without exposing the drafts", async () => {
		const {relay, logged} = setup(undefined, {
			templates: {CHAT: "invalid", HOST: "invalid", JOIN: "invalid"},
		});
		await relay.start();
		relay.settingsChanged();
		expect(logged("warn").filter(text => text.includes("template"))).toEqual([
			"[Chat Relay] Invalid chat_relay.player_chat_template. Using the message template.",
			"[Chat Relay] Invalid chat_relay.template_player_joins. Using the message template.",
			"[Chat Relay] Invalid chat_relay.template_host_connections. Using the message template.",
		]);
	});

	it("accepts a join template with only the player and rejects a foreign variable on death", async () => {
		const {relay, logged} = setup(undefined, {templates: {JOIN: "Welcome {user}!", DEATH: "{online} died"}});
		await relay.start();
		expect(logged("warn").filter(text => text.includes("template"))).toEqual([
			"[Chat Relay] Invalid chat_relay.template_player_deaths. Using the message template.",
		]);
	});

	it("identifies an invalid notification template once without logging its contents", async () => {
		const {relay, logged} = setup(undefined, {templates: {JOIN: "private draft", HOST: null}});
		await relay.start();
		relay.settingsChanged();
		const warnings = logged("warn").filter(text => text.includes("chat_relay.template_"));
		expect(warnings).toEqual([
			"[Chat Relay] Invalid chat_relay.template_player_joins. Using the message template.",
		]);
	});

	it("names what Discord says is wrong with a channel", async () => {
		const {bot, relay, logged} = setup();
		bot.access = {label: "#chat in Factory", problems: ["the bot may not send messages there"]};

		await relay.start();
		await settle();

		expect(logged("warn").some(text => text.includes("the bot may not send messages there"))).toBe(true);
	});
});

describe("the gateway for commands", () => {
	it.each([
		["no chat goes to the game", {toGame: false}],
		["no instance has a channel", {defaultChannel: ""}],
	])("is open when %s, and only with commands", async (_what, config) => {
		const withCommands = setup(undefined, {...config, commands: true});
		await withCommands.relay.start();
		expect(withCommands.bot.calls).toContain("listen false with commands");

		const without = setup(undefined, config);
		await without.relay.start();
		expect(without.bot.calls).toContain("listen false");
	});

	it("follows the first command and the last one", async () => {
		const {world, relay, bot} = setup(undefined, {toGame: false});
		await relay.start();
		world.config = {...world.config, commands: true};
		relay.commandsChanged();
		await vi.waitFor(() => expect(bot.calls.at(-1)).toBe("listen false with commands"));
	});

	it("is tried again without the Message Content intent, which commands do not need", async () => {
		vi.useFakeTimers();
		try {
			const {relay, bot} = setup(undefined, {toGame: false, commands: true});
			bot.status = NO_INTENT;
			bot.listens = [false, true];
			await relay.start();
			await vi.advanceTimersByTimeAsync(30_000);
			expect(bot.count("listen false with commands")).toBe(2);
		} finally { vi.useRealTimers(); }
	});
});
