import {describe, expect, it, vi} from "vitest";
import {mapNotices} from "../../index.js";
import {DEFAULT, fakeClock, gameNotices, instance, notices, OTHER, settle, setup} from "./setup.js";

fakeClock();

describe("Chat and maintenance channels", () => {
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

	it.each([[true, false], [false, true], [false, false]])(
		"sends chat only in the directions that are on (to Discord: %s, to the game: %s)",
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
