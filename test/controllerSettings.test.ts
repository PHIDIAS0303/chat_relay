import {describe, expect, it, vi} from "vitest";
import {DiscordBot} from "../discord/index.js";
import {plugin} from "../index.js";
import type {IconReport} from "../lib/iconReport.js";
import {IconSync} from "../lib/iconSync.js";
import {Relay} from "../relay.js";
import {CHAT, GUILD, isolated, OTHER, setup} from "./controllerSetup.js";
import {anyField} from "./fakes.js";

vi.mock("../lib/exportedIcons.js", () => import("./publishedIcons.js"));
isolated();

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
		["chat_relay.message_template", "> {content}", ["settings"]],
		// Discord already has the command by then. Only the connection may have to open.
		["chat_relay.discord_commands", {}, []],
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
		anyField(controller.config).set(field, value);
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
		const report = (value: typeof drift) => scan.mockResolvedValue([value as IconReport]);
		const warnings = () => logger.warn.mock.calls.flat().filter(text => text.includes("Check item icons")).length;
		for (const [value, total] of [[drift, 1], [drift, 1], [{...drift, exitCode: 0}, 1], [drift, 2]] as const) {
			report(value);
			await vi.advanceTimersByTimeAsync(240_000);
			expect(warnings()).toBe(total);
		}
	});
});
