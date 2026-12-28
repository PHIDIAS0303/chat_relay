import {describe, expect, it, vi} from "vitest";
import {discoverNotices, type Emit, type PluginMessage} from "../../lib/pluginEvents.js";
import type {Cluster} from "../../relay.js";
import {controllerContext, instanceRecord} from "../fakes.js";
import {DEFAULT, fakeClock, instance, notices, OTHER, settle, setup} from "./setup.js";

fakeClock();

describe("Messages from other plugins", () => {
	const key = "surface_export.export_finished";
	const active = () => true;
	const pluginNotices = {[key]: {enabled: true, maintenance: true}};
	const maintenance = {defaultChannel: OTHER, selected: notices};

	it("keeps a single outer code span for legacy messages and edited plugin fields", async () => {
		const {relay, world, bot} = setup(undefined, {pluginNotices, template: "`{content}`"});
		const send = (message: PluginMessage) => relay.pluginNotice(world.instances[0], key, message, active);
		await send("A\\`da joined");
		await send({text: "A\\`da joined", icons: [], custom: {
			override: "`{content}`", template: "`{content}`", fields: new Map(),
		}});
		expect(bot.sent.map(row => row.message)).toEqual(["`Ada joined`", "`Ada joined`"]);
	});

	it("posts nothing for a status change that has no message, and asks Discord nothing", async () => {
		const {relay, bot, world} = setup(undefined, {pluginNotices, maintenance});
		relay.instanceStatusChanged(world.instances[0], "running", "unknown");
		relay.hostEvent("Local", "resume");
		await settle();
		expect(bot.inspected).toEqual([]);
		expect(bot.sent).toEqual([]);
	});

	it("shows an icon only if the sending server and the channel's Discord server have an emoji for it", async () => {
		const games = [instance(1, "Nauvis"), instance(2, "Vulcanus")];
		const {relay, cluster, bot, world, logger} = setup(games, {pluginNotices, maintenance});
		const plugin = {name: "surface_export", controllerEntrypoint: "controller", instanceEntrypoint: "instance"};
		const config = {get: (field: string) => field !== "instance.is_template"};
		const instances = new Map(games.map(({id}) => [id, instanceRecord({id, config, status: "running"})]));
		let emit!: Emit;
		const provider = {
			events: [{name: "export_finished", label: "Export", description: "Test export",
				message: "Saved {item} ({tier})", sample: {item: "Iron ore", tier: "Rare"}}],
			subscribe(publish: Emit) { emit = publish; return () => {}; },
		};
		const context = controllerContext({
			controller: {pluginInfos: [plugin], loadedPlugins: new Set([plugin]), instances, config},
			plugins: {checkEnabled: () => true, waitFor: async () => ({chatRelayV1: provider})}, logger,
		});
		const list = discoverNotices(context, (source, event, message, current) => (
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
		const send = (id: number) => emit(instances.get(id)!, "export_finished",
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
