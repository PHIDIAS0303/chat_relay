import {describe, expect, it, vi} from "vitest";
import {DiscordBot, type ChannelAccess} from "../../discord/index.js";
import {IconSync} from "../../lib/iconSync.js";
import {watchIcons} from "../../lib/iconWatcher.js";
import {INSTANCE_CHANNEL} from "../../lib/settings.js";
import {Relay} from "../../relay.js";
import {startController} from "../controller.js";
import {
	CONNECTED, DEFAULT, fakeClock, FakeBot, instance, NO_INTENT, OTHER, REFUSED, settle, setup, UNREACHABLE,
} from "./setup.js";

fakeClock();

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
			expect(scan.mock.calls).toEqual([
				[[0, 1, 2], undefined, "reconcile"], [[0], "alpha", "reconcile"], [[1], "beta", "reconcile"],
			]);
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

	it("stops listening to Discord when no server uses a channel", async () => {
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
				patch: vi.fn(), delete: vi.fn(),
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
