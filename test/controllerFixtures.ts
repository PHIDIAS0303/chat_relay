import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ControllerConfig, InstanceConfig, isTargetVersion, type MigrationContext} from "@clusterio/lib";
import {test, vi} from "vitest";
import type {ControllerDeps} from "../controller.js";
import {DiscordBot, type ChannelAccess, type DiscordMessage} from "../discord/index.js";
import type {InviteCheckResult} from "../index.js";
import migrate from "../migration.js";
import {startController, type ClusterSetup} from "./controller.js";
import {FakeDiscord} from "./discord/fakeDiscord.js";
import {files} from "./publishedIcons.js";

// What the tests of the controller share. A test names what it needs and gets a fresh one. It is cleaned up after the
// test, also after one that failed, in the opposite order of this file: the controller stops before its Discord goes.

export const CHAT = "111111111111111111";
export const OTHER = "222222222222222222";
export const GUILD = "333333333333333333";
export const NOW = new Date("2026-03-04T05:06:07.000Z");

export const invited = (guildName: string): InviteCheckResult => ({
	verdict: "ok", brief: null, problems: [], members: null, online: null, expiresAt: null,
	place: {guildId: GUILD, guildName, guildIcon: null, channelName: "chat"},
});

/** The bot with every method that reaches Discord replaced. It finds each channel on one server. */
function stubBot() {
	const place = {guildId: GUILD, guildName: "Factory", guildIcon: null, channelName: "chat"};
	const inspect = vi.fn(async (_channel: string): Promise<ChannelAccess> => ({label: "#chat", problems: [], place}));
	const connect = vi.fn<DiscordBot["connect"]>(async () => true);
	const listen = vi.fn<DiscordBot["listen"]>(async () => true);
	const inspector = vi.fn<DiscordBot["inspector"]>(() => inspect);
	const send = vi.fn<DiscordBot["send"]>(async () => ({sent: 1}));
	const checkChannel = vi.fn<DiscordBot["checkChannel"]>(async () => ({
		verdict: "ok", brief: null, label: "#chat", problems: [], place,
	}));
	const checkInvite = vi.fn<DiscordBot["checkInvite"]>(async () => invited("Factory"));
	const closedBots = new WeakSet<DiscordBot>();
	const close = vi.fn<DiscordBot["close"]>(function(this: DiscordBot) {
		closedBots.add(this);
		return DiscordBot.prototype.close.call(this);
	});
	const isClosed = (instance: DiscordBot) => closedBots.has(instance);
	let onMessage: ConstructorParameters<typeof DiscordBot>[1] | undefined;
	const receive = async (message: DiscordMessage) => {
		if (!onMessage) { throw new Error("Controller has not created a bot yet"); }
		await onMessage(message);
	};
	const createBot: NonNullable<ControllerDeps["createBot"]> = (...args) => {
		onMessage = args[1];
		const instance = new DiscordBot(...args);
		instance.connect = connect;
		instance.listen = listen;
		instance.inspector = inspector;
		instance.send = send;
		instance.checkChannel = checkChannel;
		instance.checkInvite = checkInvite;
		instance.close = close;
		return instance;
	};
	return {
		inspect, connect, listen, inspector, send, checkChannel, checkInvite, close, createBot, receive, isClosed,
	};
}

type Running = Awaited<ReturnType<typeof startController>>;

/** Starts controllers that save in this folder, and adds each to `running`. */
function starter(directory: string, running: Running[]) {
	async function run(setup: ClusterSetup) {
		const cluster = await startController(setup);
		running.push(cluster);
		const logged = () => Object.values(cluster.logger).flatMap(({mock}) => mock.calls.flat());
		return {...cluster, logged, restart: () => restart(cluster, setup)};
	}

	/** Stop, save to disk as Clusterio does, and start again with what is on disk. */
	async function restart({stop, records, controller, logger}: Running, setup: ClusterSetup): ReturnType<typeof run> {
		await stop();
		const file = join(directory, "controller.json");
		controller.config.filepath = file;
		await controller.config.save();
		const instances = await Promise.all(records.map(async ({config, ...host}) => {
			config.filepath = join(directory, `instance-${host.id}.json`);
			await config.save();
			const {factorioVersion} = host;
			if (!isTargetVersion(factorioVersion)) { throw new Error("Invalid host version"); }
			return {...host, factorioVersion, config: await InstanceConfig.fromFile("controller", config.filepath)};
		}));
		// Attach only during the reload, just as a fresh controller registers its migration once.
		const controllerConfig = ControllerConfig.pluginMigrations;
		migrate({hooks: {controllerConfig}, logger} as unknown as MigrationContext);
		try {
			return run({...setup, instances, config: await ControllerConfig.fromFile("controller", file)});
		} finally {
			controllerConfig.detach("chat_relay");
		}
	}

	return (settings: ClusterSetup["settings"] = {}, setup: Omit<ClusterSetup, "settings" | "config"> = {}) => run({
		instances: [{id: 1}], ...setup,
		settings: {
			"controller.database_directory": directory, "chat_relay.discord_bot_token": "token",
			"chat_relay.default_channel_id": CHAT, "chat_relay.message_template": "{content}", ...settings,
		},
	});
}

export type Start = ReturnType<typeof starter>;

export const it = test
	/** Puts back what a test replaced. */
	.extend("undo", {auto: true}, ({}, {onCleanup}) => {
		onCleanup(() => {
			vi.unstubAllEnvs();
			vi.unstubAllGlobals();
			vi.restoreAllMocks();
		});
	})
	/** An empty folder. */
	.extend("directory", async ({}, {onCleanup}) => {
		const directory = await mkdtemp(join(tmpdir(), "chat-relay-controller-"));
		onCleanup(() => rm(directory, {recursive: true, force: true}));
		files.directory = directory;
		return directory;
	})
	/** A clock that stands still at NOW until the test moves it with `vi`. */
	.extend("clock", ({}, {onCleanup}) => {
		vi.useFakeTimers({now: NOW, toFake: ["Date", "performance", "setTimeout", "clearTimeout"]});
		onCleanup(() => { vi.useRealTimers(); });
	})
	/** A Discord with one server, on which the bot may use both channels. */
	.extend("discord", ({}, {onCleanup}) => {
		const discord = new FakeDiscord();
		onCleanup(() => discord.close());
		discord.addBot();
		discord.addServer(GUILD, "Factory", [CHAT, OTHER]);
		return discord;
	})
	/** Per-test bot factory override set only when the `bot` fixture is requested. */
	.extend("botFactory", () => ({current: undefined as ControllerDeps["createBot"]}))
	/** Replaces every method of the bot that reaches Discord, for tests of what the controller asks of the bot. */
	.extend("bot", ({botFactory}, {onCleanup}) => {
		const stub = stubBot();
		botFactory.current = stub.createBot;
		onCleanup(() => { botFactory.current = undefined; });
		return stub;
	})
	/** Starts a controller, which connects to `discord`. */
	.extend("start", ({directory, clock, discord, botFactory}, {onCleanup}) => {
		const running: Running[] = [];
		onCleanup(async () => {
			// One that cannot stop must not keep the others running.
			const stopping = Promise.allSettled(running.map(cluster => cluster.stop()));
			// A shutdown gives a stuck message a few seconds, which do not pass by themselves here.
			if (vi.isFakeTimers()) { await vi.advanceTimersByTimeAsync(10_000); }
			const stopped = await stopping;
			const failed = stopped.find(result => result.status === "rejected");
			if (failed) { throw failed.reason; }
		});
		const baseStart = starter(directory, running);
		return (settings: ClusterSetup["settings"] = {}, setup: Omit<ClusterSetup, "settings" | "config"> = {}) => (
			baseStart(settings, {createBot: botFactory.current, ...setup})
		);
	});
