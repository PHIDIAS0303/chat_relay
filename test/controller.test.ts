import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {DiscordBot, type ChannelAccess, type DiscordMessage} from "../discord/index.js";
import {
	ChatEvent, ChatFromDiscordEvent, InviteNoticeEvent, ListChannelsRequest, ListServersRequest, plugin,
	TestNotificationRequest, type InviteCheckResult,
} from "../index.js";
import type {IconPack} from "../lib/iconPack.js";
import {IconSync} from "../lib/iconSync.js";
import {AtlasShareRequest} from "../lib/pings.js";
import {AtlasClient} from "../lib/atlas.js";
import {Relay} from "../relay.js";
import {fromControl, fromInstance, modPack, startController, type InstanceSetup} from "./controller.js";

const files = vi.hoisted(() => ({directory: ""}));
vi.mock("../lib/exportedIcons.js", async original => {
	const {exportedIconLookup} = await original<typeof import("../lib/exportedIcons.js")>();
	const {artwork} = await import("./lib/graphicsFixture.js");
	return {
		exportedIconLookup: (...[, , warn]: Parameters<typeof exportedIconLookup>) => (
			exportedIconLookup(files.directory, artwork(), warn)
		),
	};
});

const CHAT = "111111111111111111";
const OTHER = "222222222222222222";
const GUILD = "333333333333333333";
const NOW = new Date("2026-03-04T05:06:07.000Z");
const PNG_BASE64 = /^iVBORw0KGgo/;

beforeEach(async () => {
	files.directory = await mkdtemp(join(tmpdir(), "chat-relay-controller-"));
	vi.useFakeTimers({now: NOW, toFake: ["Date", "performance", "setTimeout", "clearTimeout"]});
});
afterEach(async () => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	await rm(files.directory, {recursive: true, force: true});
});

/** A connected bot that finds every channel on one server and accepts every line. */
function stubBot() {
	const place = {guildId: GUILD, guildName: "Factory", guildIcon: null, channelName: "chat"};
	const inspect = vi.fn(async (_channel: string): Promise<ChannelAccess> => ({label: "#chat", problems: [], place}));
	const {prototype} = DiscordBot;
	return {
		inspect,
		connect: vi.spyOn(prototype, "connect").mockResolvedValue(true),
		listen: vi.spyOn(prototype, "listen").mockResolvedValue(true),
		inspector: vi.spyOn(prototype, "inspector").mockReturnValue(inspect),
		send: vi.spyOn(prototype, "send").mockResolvedValue({sent: 1}),
		checkChannel: vi.spyOn(prototype, "checkChannel").mockResolvedValue({
			verdict: "ok", brief: null, label: "#chat", problems: [], place,
		}),
		checkInvite: vi.spyOn(prototype, "checkInvite").mockResolvedValue(invited("Factory")),
	};
}

const invited = (guildName: string): InviteCheckResult => ({
	verdict: "ok", brief: null, problems: [], members: null, online: null, expiresAt: null,
	place: {guildId: GUILD, guildName, guildIcon: null, channelName: "chat"},
});

async function setup(
	settings: Record<string, unknown> = {}, instances: InstanceSetup[] = [{id: 1}], packs: IconPack[] = [],
	others: Record<string, unknown> = {},
) {
	const bot = stubBot();
	const cluster = await startController({
		settings: {"chat_relay.default_channel_id": CHAT, "chat_relay.message_template": "{content}", ...settings},
		instances, packs, others,
	});
	const logged = () => Object.values(cluster.logger).flatMap(({mock}) => mock.calls.flat());
	return {...cluster, bot, logged};
}

describe("What a changed setting does", () => {
	type Effect = "token" | "channels" | "notices" | "settings" | "icons";
	const events = [
		"instance_status", "player_joins", "host_connections", "player_leaves", "autosaves", "player_kicks",
		"player_deaths", "achievements", "rocket_launched", "research_finished",
	];
	// The names are spelled out: taken from lib/settings.ts they would change along with a mistake there.
	const controllerFields: [field: string, value: unknown, effects: Effect[]][] = [
		// A login with the new token can be another bot, with other emojis.
		["chat_relay.discord_bot_token", "new-token", ["token", "icons"]],
		["chat_relay.default_channel_id", OTHER, ["channels"]],
		["chat_relay.default_server_id", GUILD, ["channels"]],
		["chat_relay.factorio_to_discord", false, ["channels"]],
		["chat_relay.discord_to_factorio", false, ["channels"]],
		["chat_relay.separate_maintenance_channel", true, ["channels"]],
		["chat_relay.default_maintenance_channel_id", OTHER, ["channels"]],
		["chat_relay.plugin_notifications", {"a.b": {enabled: true, maintenance: false}}, ["notices"]],
		// Discord already has the command by then. Only the connection may have to open.
		["chat_relay.discord_commands", {}, []],
		["chat_relay.message_template", "> {content}", ["settings"]],
		["chat_relay.player_chat_template", "> {content}", ["settings"]],
		["chat_relay.detect_transfers", false, []],
		["chat_relay.plugin_templates", "{}", []],
		["chat_relay.template_player_transfers", "> {content}", ["settings"]],
		["chat_relay.template_player_reconnects", "> {content}", ["settings"]],
		["chat_relay.discord_invite", "abc123", ["settings"]],
		// Read for every line, with nothing to check or to reconnect.
		["chat_relay.in_game_prefix", "[D]", []],
		["chat_relay.ping_coordinates", "off", []],
		["chat_relay.ping_maps", false, []],
		...events.flatMap((event): [string, unknown, Effect[]][] => [
			[`chat_relay.notify_${event}`, event === "autosaves", ["notices"]],
			[`chat_relay.maintenance_${event}`,
				!["instance_status", "host_connections", "autosaves"].includes(event), ["notices"]],
			[`chat_relay.both_${event}`, true, ["notices"]],
			[`chat_relay.template_${event}`, "> {content}", ["settings"]],
		]),
	];

	async function watched(settings = {}) {
		vi.spyOn(DiscordBot.prototype, "emojiSession").mockReturnValue({
			generation: Symbol("bot"), applicationId: CHAT, list: vi.fn(), create: vi.fn(),
		});
		const scan = vi.spyOn(IconSync.prototype, "scan").mockResolvedValue([]);
		const calls = {
			token: vi.spyOn(Relay.prototype, "tokenChanged"),
			channels: vi.spyOn(Relay.prototype, "channelsChanged"),
			notices: vi.spyOn(Relay.prototype, "noticesChanged"),
			settings: vi.spyOn(Relay.prototype, "settingsChanged"),
		};
		const cluster = await setup(settings);
		// The first inventory check comes with the connection. The periodic one is minutes away.
		await vi.advanceTimersByTimeAsync(2000);
		scan.mockClear();
		const effects = async () => {
			await vi.advanceTimersByTimeAsync(2000);
			const seen = Object.entries({...calls, icons: scan}).filter(([, {mock}]) => mock.calls.length);
			return seen.map(([effect]) => effect);
		};
		return {...cluster, effects, scan};
	}

	it("is decided here for every field the plugin declares", () => {
		expect(controllerFields.map(([field]) => field).sort())
			.toEqual(Object.keys(plugin.controllerConfigFields!).sort());
		expect(Object.keys(plugin.instanceConfigFields!).sort())
			.toEqual(["chat_relay.channel_id", "chat_relay.maintenance_channel_id"]);
	});

	it.each([
		...controllerFields,
		["controller.default_mod_pack_id", 42, ["icons"]] as const,
		["controller.name", "Renamed", []] as const,
	])("%s", async (field, value, expected) => {
		const {controller, effects} = await watched();
		controller.config.set(field as never, value as never);
		expect(await effects()).toEqual(expected);
	});

	it.each([
		["chat_relay.channel_id", ["channels"]],
		["chat_relay.maintenance_channel_id", ["channels"]],
		["instance.name", ["channels"]],
		["factorio.mod_pack_id", ["icons"]],
		["instance.auto_start", []],
	])("%s of an instance", async (field, expected) => {
		const {hooks, records, effects} = await watched();
		await hooks.instanceConfigFieldChanged.invoke(records[0], field, "new", "old");
		expect(await effects()).toEqual(expected);
	});

	it("connects with the token as it is stored now, and logs neither it nor the old one", async () => {
		const {controller, bot, logged, effects} = await watched({"chat_relay.discord_bot_token": "old-secret"});
		expect(bot.connect.mock.calls).toEqual([["old-secret"]]);
		controller.config.set("chat_relay.discord_bot_token", "new-secret");
		await effects();
		expect(bot.connect.mock.calls).toEqual([["old-secret"], ["new-secret"]]);
		const log = logged().join("\n");
		expect(log).toContain("chat_relay.discord_bot_token");
		expect(log).not.toContain("secret");
	});

	it("checks the channels against the plugin notifications that were just stored", async () => {
		const quiet = Object.fromEntries(events.map(event => [`chat_relay.maintenance_${event}`, false]));
		const {controller, bot, effects} = await watched({
			...quiet, "chat_relay.separate_maintenance_channel": true,
			"chat_relay.default_maintenance_channel_id": OTHER,
		});
		expect(bot.inspect.mock.calls).toEqual([[CHAT]]);
		const choice = {"surface_export.finished": {enabled: true, maintenance: true}};
		controller.config.set("chat_relay.plugin_notifications", choice);
		await effects();
		expect(bot.inspect.mock.calls.slice(1)).toEqual([[CHAT], [OTHER]]);
	});

	it("checks the channel that only the default of another plugin needs, once at startup", async () => {
		const quiet = Object.fromEntries(events.map(event => [`chat_relay.maintenance_${event}`, false]));
		const defaults = {enabled: true, channel: "maintenance"};
		const {bot} = await setup({
			...quiet, "chat_relay.separate_maintenance_channel": true,
			"chat_relay.default_maintenance_channel_id": OTHER,
		}, undefined, undefined, {
			demo: {chatRelay: {events: {found: {subscribe: () => {}, template: "Found it", defaults}}}},
		});
		await vi.advanceTimersByTimeAsync(2000);
		expect(bot.inspect.mock.calls.flat()).toContain(OTHER);
	});

	it("posts what another plugin sends by its default, unless an admin saved a choice", async () => {
		const on = {enabled: true, maintenance: false};
		for (const [defaults, saved, posts] of [
			[undefined, undefined, 0], [{enabled: true}, undefined, 1],
			[{enabled: true}, {...on, enabled: false}, 0], [undefined, on, 1],
		] as const) {
			let send!: (instance: unknown) => void;
			const subscribe = (given: typeof send) => { send = given; };
			const {bot, controller} = await setup({
				...saved && {"chat_relay.plugin_notifications": {"demo.found": saved}},
			}, undefined, undefined, {
				demo: {chatRelay: {events: {found: {subscribe, template: "Found it", defaults}}}},
			});
			send(controller.instances.get(1));
			await vi.advanceTimersByTimeAsync(10);
			expect(bot.send.mock.calls.map(([channel, text]) => [channel, text]))
				.toEqual(Array(posts).fill([CHAT, "Found it"]));
			vi.restoreAllMocks();
		}
	});

	it("does not let an event that is off use up the messages of the others", async () => {
		const send: Record<string, (instance: unknown) => void> = {};
		const event = (name: string, enabled: boolean) => ({
			subscribe: (given: (instance: unknown) => void) => { send[name] = given; },
			template: name, defaults: {enabled},
		});
		const {bot, controller} = await setup({}, undefined, undefined, {
			demo: {chatRelay: {events: {quiet: event("quiet", false), found: event("found", true)}}},
		});
		for (let i = 0; i < 10; i++) { send.quiet(controller.instances.get(1)); }
		send.found(controller.instances.get(1));
		await vi.advanceTimersByTimeAsync(10);
		expect(bot.send.mock.calls.map(([, text]) => text)).toEqual(["found"]);
	});

	it("reads the inventory when mod packs change, unless scheduled checks are turned off", async () => {
		const first = await watched();
		await first.hooks.modPacksUpdated.invoke();
		expect(await first.effects()).toEqual(["icons"]);
		await first.hooks.shutdown.invoke();
		vi.restoreAllMocks();

		vi.stubEnv("CHAT_RELAY_ICON_RECONCILE", "false");
		const {hooks, scan} = await watched();
		await hooks.modPacksUpdated.invoke();
		await vi.advanceTimersByTimeAsync(600_000);
		expect(scan).not.toHaveBeenCalled();
	});

	it("warns about outdated icons once, and again only after they were in order", async () => {
		const {scan, logger} = await watched();
		const drift = {packId: 42, exitCode: 1, usable: 3, pending: 0, steps: ["Sync changed icons."]};
		const report = (value: object) => scan.mockResolvedValue([value] as never);
		const warnings = () => logger.warn.mock.calls.flat().filter(text => text.includes("Check item icons")).length;
		for (const [value, total] of [[drift, 1], [drift, 1], [{...drift, exitCode: 0}, 1], [drift, 2]] as const) {
			report(value);
			await vi.advanceTimersByTimeAsync(240_000);
			expect(warnings()).toBe(total);
		}
	});
});

describe("Lines from an instance", () => {
	const line = (message: string, extra: Partial<ChatEvent> = {}) => (
		Object.assign(new ChatEvent("Payload name", NOW.toISOString(), message, "CHAT"), extra)
	);

	it.each([
		["default", {}, "coop", CHAT, true],
		["saved coordinates", {"chat_relay.ping_coordinates": "coordinates"}, "coop", CHAT, true],
		["legacy", {"chat_relay.ping_coordinates": "map-preview"}, "coop", CHAT, true],
		["disabled", {"chat_relay.ping_maps": false}, "coop", CHAT, false],
		["legacy disabled", {"chat_relay.ping_coordinates": "map-preview", "chat_relay.ping_maps": false},
			"coop", CHAT, false],
		["missing share", {"chat_relay.ping_maps": true}, "", CHAT, false],
		["different route", {}, "coop", OTHER, false],
	] as const)("sends GPS text with a map only when allowed (%s)", async (_, fields, share, channel, attach) => {
		vi.stubEnv("CHAT_RELAY_ATLAS_URL", "https://atlas.invalid/v1/ping");
		vi.stubEnv("CHAT_RELAY_ATLAS_TOKEN", "test");
		vi.stubEnv("CHAT_RELAY_ATLAS_SHARE", share);
		vi.stubEnv("CHAT_RELAY_ATLAS_CHANNEL", channel);
		vi.stubEnv("CHAT_RELAY_ATLAS_INSTANCE", "1");
		vi.stubEnv("CHAT_RELAY_ATLAS_WORLD", "test-world");
		const jpeg = Buffer.from([255, 216, 255, 217]);
		const request = vi.fn(async () => new Response(jpeg, {headers: {
			"content-type": "image/jpeg", "content-length": "4", "x-atlas-size": "512x512",
			"x-atlas-instance": "1", "x-atlas-channel": CHAT, "x-atlas-share": "coop", "x-atlas-world": "test-world",
		}}));
		vi.stubGlobal("fetch", request);
		const {call, bot} = await setup(fields);
		expect(await call(new AtlasShareRequest())).toBe(Boolean(share && channel === CHAT));
		bot.inspect.mockResolvedValue({label: "#chat", problems: [], canAttach: true});
		await call(line("Ada: here \\[gps=1,2,nauvis\\]", {atlasWorld: "test-world"}), fromInstance(1));
		expect(request).toHaveBeenCalledTimes(attach ? 1 : 0);
		expect(bot.send).toHaveBeenCalledExactlyOnceWith(CHAT, expect.stringContaining("Nauvis (1, 2)"),
			attach ? {mapJpeg: jpeg} : undefined, expect.any(Function));
	});

	it.each(["coordinates", "map-preview", "as-typed", "off"])("checks Atlas for readable GPS (%s)", async mode => {
		const lookup = vi.spyOn(AtlasClient.prototype, "forPing").mockReturnValue(undefined);
		const {call, bot} = await setup({"chat_relay.ping_coordinates": mode});
		const message = "Ada: here \\[gps=1,2,nauvis\\]";
		await call(line(message), fromInstance(1));
		expect(lookup).not.toHaveBeenCalled();
		await call(line(message, {atlasWorld: "test-world"}), fromInstance(1));
		if (mode === "coordinates" || mode === "map-preview") {
			expect(lookup).toHaveBeenCalledExactlyOnceWith({
				point: {x: 1, y: 2, surface: "nauvis"}, instanceId: 1, worldId: "test-world", sentAt: NOW.getTime(),
			}, expect.any(Function));
			expect(bot.send.mock.calls[1][1]).toContain("Nauvis (1, 2)");
		} else {
			expect(lookup).not.toHaveBeenCalled();
		}
	});

	it("take the instance from the connection, and are dropped when it is unknown", async () => {
		const {call, bot, logged} = await setup({"chat_relay.message_template": "[{instance_name}] {content}"});
		await call(line("Ada: hello"), fromInstance(9));
		expect(bot.send).not.toHaveBeenCalled();
		expect(logged().join("\n")).not.toContain("hello");
		await call(line("Ada: hello"), fromInstance(1));
		expect(bot.send).toHaveBeenCalledOnce();
		expect(bot.send.mock.calls[0].slice(0, 2)).toEqual([CHAT, "[Instance 1] Ada: hello"]);
	});

	it("fill a join template, and fall back to the shared one for a host that reports no values", async () => {
		const {call, bot} = await setup({
			"chat_relay.message_template": "[{instance_name}] {content}",
			"chat_relay.template_player_joins": "Welcome {user} ({online})",
		});
		const said = "**`Ada`** joined the game · 2 online";
		await call(line(said, {kind: "JOIN", values: {player: "Ada", online: 2}}), fromInstance(1));
		await call(line(said, {kind: "JOIN"}), fromInstance(1));
		expect(bot.send.mock.calls.map(([, text]) => text)).toEqual(["Welcome Ada (2)", `[Instance 1] ${said}`]);
	});

	it("sends separate events for a legacy host without a transfer identity", async () => {
		const {call, bot} = await setup({}, [{id: 1}, {id: 2}]);
		await call(line("Ada left", {kind: "LEAVE"}), fromInstance(1));
		await call(line("Ada joined", {kind: "JOIN"}), fromInstance(2));
		expect(bot.send.mock.calls.map(([, text]) => text)).toEqual(["Ada left", "Ada joined"]);
	});

	it.each([
		["2026-01-02T03:04:05.000Z", "03:04:05"],
		["2026-01-02T03:04:05+02:00", "01:04:05"],
		// Without a zone, or without a date, the line gets the time it arrived.
		["2026-01-02 03:04:05", "05:06:07"],
		["yesterday", "05:06:07"],
		["", "05:06:07"],
	])("stamped %j are posted with %s", async (datetime, clock) => {
		const {call, bot} = await setup({"chat_relay.message_template": "{utctime:T} {content}"});
		await call(line("Ada: hello", {datetime}), fromInstance(1));
		expect(bot.send.mock.calls[0][1]).toBe(`${clock} Ada: hello`);
	});

	const achievement = {id: "getting-on-track", title: "Getting on track", icon: "from-host"};
	const cards = async (instances: InstanceSetup[], event: ChatEvent) => {
		const {call, bot} = await setup(
			{"controller.default_mod_pack_id": 42}, instances,
			// The second pack exists and has no catalog.
			[modPack(), modPack(43)],
		);
		bot.send.mockClear();
		await call(event, fromInstance(1));
		expect(bot.send).toHaveBeenCalledOnce();
		return bot.send.mock.calls[0][2];
	};

	it("show an achievement with artwork from the instance's own pack only, never from the host", async () => {
		const event = line("unlocked", {kind: "ACHIEVEMENT", achievement});
		const {icon: _icon, ...text} = achievement;
		const card = await cards([{id: 1}], event);
		expect(card).toEqual({...text, icon: expect.stringMatching(PNG_BASE64)});
		// Another pack's artwork can show something else under the same name.
		expect(await cards([{id: 1, settings: {"factorio.mod_pack_id": 43}}], event)).toEqual(text);
		const unknown = {...achievement, id: "unknown"};
		expect(await cards([{id: 1}], line("unlocked", {kind: "ACHIEVEMENT", achievement: unknown})))
			.toEqual({...text, id: "unknown"});
	});

	it("show research with its technology, and as text without artwork", async () => {
		const technology = "mining-productivity-3";
		const event = line("researched", {kind: "RESEARCH", technology});
		expect(await cards([{id: 1}], event)).toEqual({researchIcon: expect.stringMatching(PNG_BASE64)});
		expect(await cards([{id: 1, settings: {"factorio.mod_pack_id": 43}}], event)).toBeUndefined();
		// Fields that belong to another kind of line are ignored.
		expect(await cards([{id: 1}], line("Ada: hi", {technology, achievement}))).toBeUndefined();
	});
});

describe("Lines from Discord", () => {
	it.each([["[D]", "[D]"], [null, ""]])("carry the in-game prefix %j as %j", async (prefix, sent) => {
		const {controller, bot} = await setup(
			{"chat_relay.in_game_prefix": prefix}, [{id: 1}, {id: 2, status: "stopped"}],
		);
		const message: DiscordMessage = {channelId: CHAT, authorName: "Ada", content: "hello"};
		await Reflect.get(bot.connect.mock.contexts[0], "onMessage")(message);
		expect(controller.sendTo.mock.calls).toEqual([
			[{instanceId: 1}, new ChatFromDiscordEvent("Ada", "hello", sent)],
		]);
	});
});

describe("The invite", () => {
	const INVITE = "chat_relay.discord_invite";
	const joining = {type: "join", name: "Ada"};
	const notice = (code: string, server?: string) => (
		[{instanceId: 1}, new InviteNoticeEvent("Ada", `https://discord.gg/${code}`, server)]
	);

	it("is sent to the instance a player joins, and for no other player event", async () => {
		const {hooks, records, controller, bot} = await setup({[INVITE]: "abc123"});
		await hooks.playerEvent.invoke(records[0], {type: "leave", name: "Ada"});
		await hooks.playerEvent.invoke(records[0], {type: "import", name: "Ada"});
		expect(bot.checkInvite).not.toHaveBeenCalled();
		await hooks.playerEvent.invoke(records[0], joining);
		expect(controller.sendTo.mock.calls).toEqual([notice("abc123", "Factory")]);
	});

	it.each([null, "off", "not an invite"])("is not looked up or sent when it is %j", async invite => {
		const {hooks, records, controller, bot} = await setup({[INVITE]: invite});
		await hooks.playerEvent.invoke(records[0], joining);
		expect(bot.checkInvite).not.toHaveBeenCalled();
		expect(controller.sendTo).not.toHaveBeenCalled();
	});

	it.each([null, "def456"])("is not sent when it became %j while its server was looked up", async replacement => {
		const {hooks, records, controller, bot} = await setup({[INVITE]: "abc123"});
		const answer = Promise.withResolvers<InviteCheckResult>();
		bot.checkInvite.mockReturnValueOnce(answer.promise);
		const joined = hooks.playerEvent.invoke(records[0], joining);
		await vi.waitFor(() => expect(bot.checkInvite).toHaveBeenCalledWith("abc123"));
		controller.config.set(INVITE, replacement);
		answer.resolve(invited("Old server"));
		await joined;
		expect(controller.sendTo).not.toHaveBeenCalled();

		bot.checkInvite.mockResolvedValueOnce(invited("New server"));
		await hooks.playerEvent.invoke(records[0], joining);
		expect(controller.sendTo.mock.calls).toEqual(replacement ? [notice("def456", "New server")] : []);
	});

	it("is sent without a server name when Discord does not answer, and a stopped instance only warns", async () => {
		const {hooks, records, controller, bot, logger} = await setup({[INVITE]: "abc123"});
		bot.checkInvite.mockRejectedValueOnce(new Error("offline"));
		await hooks.playerEvent.invoke(records[0], joining);
		expect(controller.sendTo.mock.calls).toEqual([notice("abc123")]);
		controller.sendTo.mockRejectedValueOnce(new Error("Instance stopped. Rejected https://discord.gg/abc123"));
		await hooks.playerEvent.invoke(records[0], joining);
		expect(logger.warn).toHaveBeenLastCalledWith(
			"[Chat Relay] Could not send the Discord invite to instance 1.",
		);
	});
});

describe("Test notifications", () => {
	const test = (instanceId: number | null = null, chat = CHAT) => (
		new TestNotificationRequest("AUTOSAVE", instanceId, chat, null, GUILD, "[{instance_name}] {content}")
	);

	it("allow four at once for each connection, then one every two seconds", async () => {
		const {call, bot} = await setup();
		for (let i = 0; i < 4; i++) { await call(test()); }
		await expect(call(test())).rejects.toThrow("Wait a few seconds");
		expect(bot.send).toHaveBeenCalledTimes(4);
		await call(test(), fromControl(2));
		await vi.advanceTimersByTimeAsync(1999);
		await expect(call(test())).rejects.toThrow("Wait a few seconds");
		await vi.advanceTimersByTimeAsync(1);
		await call(test());
		await expect(call(test())).rejects.toThrow("Wait a few seconds");
		expect(bot.send).toHaveBeenCalledTimes(6);
	});

	it("count refused attempts too", async () => {
		const {call} = await setup();
		for (let i = 0; i < 4; i++) { await expect(call(test(9))).rejects.toThrow("Choose an available instance."); }
		await expect(call(test(9))).rejects.toThrow("Wait a few seconds");
	});

	it.each([
		["unknown", 9], ["deleted", 2], ["a template", 3],
	])("refuse an instance that is %s before asking Discord", async (_state, id) => {
		const {call, bot} = await setup({}, [
			{id: 1}, {id: 2, status: "deleted"}, {id: 3, settings: {"instance.is_template": true}},
		]);
		await expect(call(test(id))).rejects.toThrow("Choose an available instance.");
		expect(bot.checkChannel).not.toHaveBeenCalled();
		expect(bot.send).not.toHaveBeenCalled();
	});

	it("go to the saved channel of the instance under its own name", async () => {
		const {call, bot} = await setup({}, [{id: 1, settings: {"chat_relay.channel_id": OTHER}}]);
		await expect(call(test(1))).rejects.toThrow("The saved route is missing or has changed.");
		await call(test(1, OTHER));
		expect(bot.send.mock.calls).toEqual([[OTHER, "[Instance 1] 💾 `_autosave2.zip` -test"]]);
	});

	it.each([
		["is deleted", (record: {status: string}) => { record.status = "deleted"; }, "Choose an available instance."],
		["changes channel", (record: {config: {set(field: string, value: string): void}}) => (
			record.config.set("chat_relay.channel_id", OTHER)
		), "The saved route is missing or has changed."],
	])("stop when the instance %s while its channel is checked", async (_event, change, message) => {
		const {call, bot, records} = await setup();
		const checked = await DiscordBot.prototype.checkChannel(CHAT);
		bot.checkChannel.mockImplementationOnce(async () => {
			change(records[0] as never);
			return checked;
		});
		await expect(call(test(1))).rejects.toThrow(message);
		expect(bot.send).not.toHaveBeenCalled();
	});
});

describe("Cluster events", () => {
	it("name the instance and its status, and the host or its ID", async () => {
		const {hooks, records, controller, bot} = await setup({
			"chat_relay.message_template": "[{instance_name}] {content}",
		});
		controller.hosts.set(5, {name: "East"});
		await hooks.instanceStatusChanged.invoke(records[0], "starting");
		await hooks.hostConnectionEvent.invoke({id: 5}, "connect");
		await hooks.hostConnectionEvent.invoke({id: 6}, "close");
		await vi.waitFor(() => expect(bot.send).toHaveBeenCalledTimes(3));
		expect(bot.send.mock.calls.map(([, text]) => text)).toEqual([
			expect.stringMatching(/^\[Instance 1\] .*(start|running|online)/i),
			expect.stringMatching(/^\[East\] /), expect.stringMatching(/^\[6\] /),
		]);
	});

	it("tell an unanswered server or channel list from an empty one", async () => {
		const {call} = await setup();
		const servers = vi.spyOn(DiscordBot.prototype, "listServers").mockResolvedValue(null);
		const channels = vi.spyOn(DiscordBot.prototype, "listChannels").mockResolvedValue(null);
		expect(await call(new ListServersRequest())).toEqual({listed: false, servers: []});
		expect(await call(new ListChannelsRequest(GUILD))).toEqual({listed: false, channels: []});
		servers.mockResolvedValue([]);
		channels.mockResolvedValue([]);
		expect(await call(new ListServersRequest())).toEqual({listed: true, servers: []});
		expect(await call(new ListChannelsRequest(GUILD))).toEqual({listed: true, channels: []});
	});
});
