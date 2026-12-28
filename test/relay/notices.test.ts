import {describe, expect, it, vi} from "vitest";
import {mapNotices} from "../../index.js";
import {DEFAULT, fakeClock, gameNotices, instance, notices, OTHER, settle, setup} from "./setup.js";

fakeClock();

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
