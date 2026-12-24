import {
	ApplicationFlags, ChannelType, PermissionFlagsBits, RESTJSONErrorCodes, Routes, type Message,
} from "discord.js";
import {describe, expect, it, vi} from "vitest";

import {DiscordBot, type DiscordConnections, type GatewayClient} from "../../discord/bot.js";
import {parseChannelSetting, type ChannelId} from "../../lib/channels.js";
import {mockLogger} from "../logger.js";

/** A channel ID the way the plugin gets one: through the parser. */
function channelId(text: string): ChannelId {
	const setting = parseChannelSetting(text);
	if (setting.kind !== "channel") { throw new Error(`${text} is not a channel ID`); }

	return setting.id;
}

const CHANNEL = channelId("123456789012345678");

/** A gateway that reaches nothing. What discord.js would say is said with `emit`. */
class FakeGateway implements GatewayClient {
	readonly listeners = new Map<string, (arg?: unknown) => void>();
	loggedInWith: string | null = null;
	destroyed = false;

	constructor(private readonly loginError: Error | null, readonly readsMessages: boolean) {}

	on(event: string, listener: (arg: never) => void): this {
		this.listeners.set(event, listener as (arg?: unknown) => void);
		return this;
	}

	async login(token: string): Promise<void> {
		if (this.loginError) { throw this.loginError; }
		this.loggedInWith = token;
	}

	async destroy(): Promise<void> {
		this.destroyed = true;
	}

	emit(event: string, arg?: unknown): void {
		this.listeners.get(event)?.(arg);
	}
}

/** A Discord that knows one bot, and takes every line that is posted. */
function fakeDiscord() {
	const world = {
		/** The tokens a REST client was made with, in order. */
		tokens: [] as string[],
		posts: [] as {route: string, body: unknown}[],
		files: [] as string[],
		rejectCard: false,
		roles: null as unknown,
		commands: [] as unknown[],
		/** What Discord answers about members, by route and query. */
		members: (_asked: string): unknown => { throw new Error("Discord has no members"); },
		gateways: [] as FakeGateway[],
		/** What Discord answers when the bot asks who it is, in place of the bot. */
		meError: null as unknown,
		/** What Discord answers to every post, in place of taking it. */
		postError: null as unknown,
		/** One per gateway that is opened, in order: the login of that one fails with it. */
		loginErrors: [] as (Error | null)[],
		flags: ApplicationFlags.GatewayMessageContent as number,
		flagsError: null as Error | null,
	};

	const connections: DiscordConnections = {
		rest: (token) => {
			world.tokens.push(token);
			return {
				get: async (route, options) => {
					if (route === Routes.user("@me")) {
						if (world.meError) { throw world.meError; }
						return {id: "42", username: "Relay", avatar: "a1b2"};
					}
					if (world.roles && route.endsWith("/roles")) { return world.roles; }
					if (route.endsWith("/commands")) { return world.commands; }
					if (route.includes("/members/")) { return world.members(`${route}?${options?.query ?? ""}`); }
					if (route === "/applications/@me") {
						if (world.flagsError) { throw world.flagsError; }
						return {flags: world.flags};
					}
					throw new Error(`Discord was asked for ${route}`);
				},
				post: async (route, {body, files}) => {
					if (world.rejectCard && files) {
						const code = RESTJSONErrorCodes.MissingPermissions;
						throw Object.assign(new Error("Permission changed"), {code});
					}
					if (world.postError) { throw world.postError; }
					if (files) { world.files.push(...files.map(file => file.name)); }
					world.posts.push({route, body});
				},
				delete: async () => undefined,
			};
		},
		gateway: readsMessages => {
			const gateway = new FakeGateway(world.loginErrors.shift() ?? null, readsMessages);
			world.gateways.push(gateway);
			return gateway;
		},
	};

	return {world, connections};
}

function setup() {
	const {world, connections} = fakeDiscord();
	const logger = mockLogger();
	const onMessage = vi.fn(async () => {});
	const onGatewayLost = vi.fn();
	const onCommand = vi.fn(async () => "Kicked.");
	const bot = new DiscordBot(logger, onMessage, onGatewayLost, connections, {
		ours: () => true, use: onCommand, suggest: () => [],
	});

	return {bot, world, logger, onMessage, onGatewayLost, onCommand};
}

/** A line somebody wrote in a server, as discord.js hands it over. */
const written = (over: Record<string, unknown> = {}) => ({
	author: {bot: false, username: "ada"},
	member: {displayName: "Ada"},
	inGuild: () => true,
	system: false,
	content: "hello",
	cleanContent: "hello",
	channelId: CHANNEL,
	...over,
}) as unknown as Message;

/** Somebody used a command, as discord.js hands it over. */
const usedCommand = () => ({
	isChatInputCommand: () => true, isAutocomplete: () => false, commandName: "kick", guildId: "1", member: null,
	user: {id: "2", username: "ada", bot: false}, options: {getString: () => null, data: []},
	deferReply: vi.fn(), editReply: vi.fn(),
});

describe("DiscordBot.connect", () => {
	it("is connected as the bot Discord names, and reads messages with the intent", async () => {
		const {bot, world} = setup();

		expect(await bot.connect("token-1")).toBe(true);
		expect(world.tokens).toEqual(["token-1"]);
		expect(bot.status).toMatchObject({
			state: "connected", name: "Relay", userId: "42", avatar: "a1b2", readsMessages: true, inbound: "off",
		});
	});

	it("has no token to try when none is stored", async () => {
		const {bot, world} = setup();

		expect(await bot.connect(undefined)).toBe(false);
		expect(bot.status.state).toBe("no_token");
		expect(world.tokens).toEqual([]);
	});

	it("is refused when Discord does not know the token", async () => {
		const {bot, world} = setup();
		world.meError = Object.assign(new Error("401: Unauthorized"), {status: 401});

		expect(await bot.connect("bad")).toBe(false);
		expect(bot.status.state).toBe("refused");
	});

	it("is unreachable when Discord fails for any other reason, which says nothing about the token", async () => {
		const {bot, world} = setup();
		world.meError = new Error("getaddrinfo ENOTFOUND discord.com");

		expect(await bot.connect("token-1")).toBe(false);
		expect(bot.status.state).toBe("unreachable");
	});

	it("says that the Message Content intent is missing", async () => {
		const {bot, world, logger} = setup();
		world.flags = 0;

		expect(await bot.connect("token-1")).toBe(true);
		expect(bot.status.readsMessages).toBe(false);
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Message Content intent"));
	});

	it("never writes the token to the log", async () => {
		const {bot, world, logger} = setup();
		world.loginErrors = [new Error("login failed")];
		await bot.connect("secret-token");
		await bot.listen(true);

		const lines = [logger.verbose, logger.info, logger.warn, logger.error].flatMap(log => log.mock.calls.flat());
		expect(lines.join("\n")).not.toContain("secret-token");
	});
});

describe("DiscordBot.refreshIntent", () => {
	it("finds the intent that was turned on since the bot connected", async () => {
		const {bot, world, logger} = setup();
		world.flags = 0;
		await bot.connect("token-1");

		expect(await bot.refreshIntent()).toBe(false);

		world.flags = ApplicationFlags.GatewayMessageContentLimited;
		expect(await bot.refreshIntent()).toBe(true);
		expect(bot.status.readsMessages).toBe(true);
		const update = expect.stringContaining("now has the Message Content intent");
		expect(logger.verbose).toHaveBeenCalledExactlyOnceWith(update);
		expect(logger.info).not.toHaveBeenCalledWith(update);
	});

	it("asks nothing while the bot has the intent", async () => {
		const {bot} = setup();
		await bot.connect("token-1");

		expect(await bot.refreshIntent()).toBe(false);
	});
});

describe("DiscordBot.listen", () => {
	it("opens a gateway with the token Discord took", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");

		expect(await bot.listen(true)).toBe(true);
		expect(world.gateways).toHaveLength(1);
		expect(world.gateways[0].loggedInWith).toBe("token-1");
		expect(bot.status.inbound).toBe("listening");
	});

	it("opens one gateway, however often it is asked to", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");
		await Promise.all([bot.listen(true), bot.listen(true)]);
		await bot.listen(true);

		expect(world.gateways).toHaveLength(1);
	});

	it("opens nothing while the bot is not connected", async () => {
		const {bot, world} = setup();
		await bot.connect(undefined);

		expect(await bot.listen(true)).toBe(true);
		expect(world.gateways).toHaveLength(0);
		expect(bot.status.inbound).toBe("off");
	});

	it("says when Discord would not open the gateway, and opens it when asked again", async () => {
		const {bot, world, logger} = setup();
		world.loginErrors = [new Error("gateway unavailable")];
		await bot.connect("token-1");

		expect(await bot.listen(true)).toBe(false);
		expect(bot.status).toMatchObject({state: "connected", inbound: "down"});
		expect(world.gateways[0].destroyed).toBe(true);
		expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("gateway login failed"));

		expect(await bot.listen(true)).toBe(true);
		expect(bot.status.inbound).toBe("listening");
	});

	it("closes the gateway when nothing is to be received", async () => {
		const {bot, world, onGatewayLost} = setup();
		await bot.connect("token-1");
		await bot.listen(true);

		expect(await bot.listen(false)).toBe(true);
		expect(world.gateways[0].destroyed).toBe(true);
		expect(bot.status.inbound).toBe("off");

		// discord.js says this for a gateway that was closed on purpose too.
		world.gateways[0].emit("shardDisconnect");
		expect(onGatewayLost).not.toHaveBeenCalled();
	});

	it("says when an open gateway is gone for good", async () => {
		const {bot, world, onGatewayLost} = setup();
		await bot.connect("token-1");
		await bot.listen(true);

		world.gateways[0].emit("shardDisconnect");

		expect(onGatewayLost).toHaveBeenCalledTimes(1);
		expect(bot.status.inbound).toBe("down");
		expect(world.gateways[0].destroyed).toBe(true);

		// It is opened again when the controller asks.
		expect(await bot.listen(true)).toBe(true);
		expect(world.gateways).toHaveLength(2);
		expect(bot.status.inbound).toBe("listening");
	});

	it("drops the gateway of the old token when another one is stored", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");
		await bot.listen(true);

		await bot.connect("token-2");

		expect(world.gateways[0].destroyed).toBe(true);
		expect(bot.status.inbound).toBe("off");

		await bot.listen(true);
		expect(world.gateways[1].loggedInWith).toBe("token-2");
	});
});

describe("DiscordBot dashboard lookups", () => {
	const GUILD = "223456789012345678";
	const ids = ["323456789012345678", "423456789012345678", "523456789012345678"].map(channelId);

	async function connected() {
		const {connections} = fakeDiscord();
		const asked: string[] = [];
		const answers = {roles: [] as string[], failGuild: false};
		const bot = new DiscordBot(mockLogger(), async () => {}, undefined, {
			...connections,
			rest: token => {
				const rest = connections.rest(token);
				return {...rest, get: async route => {
					if (!route.startsWith("/channels/") && !route.startsWith("/guilds/")) { return rest.get(route); }
					asked.push(route);
					if (route === `/guilds/${GUILD}`) {
						if (answers.failGuild) { throw new Error("Discord is down"); }
						const permissions = String(PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages);
						return {id: GUILD, name: "Demo", owner_id: "1", roles: [
							{id: GUILD, permissions: "0"}, {id: "77", permissions},
						]};
					}
					if (route.includes("/members/")) { return {roles: answers.roles}; }
					if (route.endsWith("/channels")) { return []; }
					if (route.endsWith("/threads/active")) { return {threads: []}; }
					return {id: route.slice(10), guild_id: GUILD, type: ChannelType.GuildText, name: "chat"};
				}};
			},
		});
		await bot.connect("token");
		const server = () => asked.filter(route => (
			route === `/guilds/${GUILD}` || route.startsWith(`/guilds/${GUILD}/members/`)
		));
		return {bot, asked, answers, server};
	}

	it("reads a server once for all the channels and lists of one page load", async () => {
		const {bot, asked, answers, server} = await connected();
		answers.roles = ["77"];
		const checks = await Promise.all(ids.map(id => bot.checkChannel(id)));
		await bot.listChannels(GUILD);
		expect(checks.map(check => check.verdict)).toEqual(["ok", "ok", "ok"]);
		expect(server()).toHaveLength(2);
		expect(asked.filter(route => route.startsWith("/channels/"))).toHaveLength(3);
	});

	it("notices a new role when the page is refreshed, and always asks about the channel itself", async () => {
		vi.useFakeTimers();
		try {
			const {bot, asked, answers} = await connected();
			expect((await bot.checkChannel(ids[0])).verdict).toBe("refused");
			answers.roles = ["77"];
			vi.advanceTimersByTime(1_000);
			expect((await bot.checkChannel(ids[0])).verdict).toBe("ok");
			await bot.checkChannel(ids[0]);
			expect(asked.filter(route => route.startsWith("/channels/"))).toHaveLength(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it("asks again after a failed server lookup or a new token", async () => {
		vi.useFakeTimers();
		try {
			const {bot, answers, server} = await connected();
			answers.roles = ["77"];
			answers.failGuild = true;
			expect((await bot.checkChannel(ids[0])).verdict).toBe("unchecked");
			answers.failGuild = false;
			vi.advanceTimersByTime(1_000);
			expect((await bot.checkChannel(ids[0])).verdict).toBe("ok");
			const before = server().length;
			await bot.connect("another");
			expect((await bot.checkChannel(ids[0])).verdict).toBe("ok");
			expect(server()).toHaveLength(before + 2);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("DiscordBot receiving", () => {
	const listening = async () => {
		const made = setup();
		await made.bot.connect("token-1");
		await made.bot.listen(true);
		return made;
	};

	it("hands over a line somebody wrote in a server", async () => {
		const {world, onMessage} = await listening();
		world.gateways[0].emit("messageCreate", written());

		await vi.waitFor(() => expect(onMessage).toHaveBeenCalledTimes(1));
		expect(onMessage).toHaveBeenCalledWith({channelId: CHANNEL, authorName: "Ada", content: "hello"});
	});

	it("reports a failed inbound handler without repeating the message", async () => {
		const {world, onMessage, logger} = await listening();
		onMessage.mockRejectedValueOnce(new Error("Rejected private line"));
		world.gateways[0].emit("messageCreate", written({content: "private line"}));
		await vi.waitFor(() => expect(logger.error).toHaveBeenCalled());
		expect(logger.error).toHaveBeenCalledExactlyOnceWith(
			"[Chat Relay] Failed to process an incoming Discord message.",
		);
	});

	it.each([
		["a line by a bot, which is how its own lines do not come back", {author: {bot: true, username: "Relay"}}],
		["a direct message", {inGuild: () => false}],
		["a line Discord wrote itself", {system: true}],
		["a line without text", {content: ""}],
	])("hands over nothing for %s", async (_what, over) => {
		const {world, onMessage} = await listening();
		world.gateways[0].emit("messageCreate", written(over));

		await new Promise(resolve => setImmediate(resolve));
		expect(onMessage).not.toHaveBeenCalled();
	});

	it("removing a token disconnects both directions and ignores late gateway events", async () => {
		const {bot, world, onMessage} = await listening();
		await bot.connect(undefined);

		expect(world.gateways[0].destroyed).toBe(true);
		expect(bot.status).toMatchObject({state: "no_token", inbound: "off"});
		expect(await bot.send(CHANNEL, "hi")).toEqual({sent: 0});
		expect(world.posts).toEqual([]);
		world.gateways[0].emit("messageCreate", written());
		await new Promise(resolve => setImmediate(resolve));
		expect(onMessage).not.toHaveBeenCalled();
	});

	it("answers a command, and none from a gateway that was replaced", async () => {
		const {bot, world, onCommand} = await listening();
		const interaction = usedCommand();
		world.gateways[0].emit("interactionCreate", interaction);
		await vi.waitFor(() => expect(interaction.editReply).toHaveBeenCalledTimes(1));
		await bot.connect("token-2");
		world.gateways[0].emit("interactionCreate", interaction);
		await new Promise(resolve => setImmediate(resolve));
		expect(onCommand).toHaveBeenCalledTimes(1);
	});

	it("logs an answer that Discord did not take", async () => {
		const {world, logger} = await listening();
		world.gateways[0].emit("interactionCreate", {
			...usedCommand(), deferReply: async () => { throw new Error("Unknown interaction"); },
		});
		await vi.waitFor(() => expect(logger.error).toHaveBeenCalledTimes(1));
		expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("Unknown interaction"));
	});

	it("hands over nothing once it is closed", async () => {
		const {bot, world, onMessage} = await listening();
		await bot.close();
		world.gateways[0].emit("messageCreate", written());

		await new Promise(resolve => setImmediate(resolve));
		expect(onMessage).not.toHaveBeenCalled();
		expect(world.gateways[0].destroyed).toBe(true);
	});
});

describe("The gateway for commands", () => {
	it("does not need the Message Content intent, and reads no chat", async () => {
		const {bot, world, onMessage} = setup();
		world.flags = 0;
		await bot.connect("token-1");
		expect(await bot.listen(false, true)).toBe(true);
		expect(world.gateways.map(({readsMessages}) => readsMessages)).toEqual([false]);
		world.gateways[0].emit("messageCreate", written());
		await new Promise(resolve => setImmediate(resolve));
		expect(onMessage).not.toHaveBeenCalled();
	});

	it("still opens when chat is wanted too and the intent is missing", async () => {
		const {bot, world} = setup();
		world.flags = 0;
		await bot.connect("token-1");
		await bot.listen(true, true);
		expect(world.gateways.map(({readsMessages}) => readsMessages)).toEqual([false]);
	});

	it.each([
		["was unknown", new Error("Discord hiccup")],
		["was taken away later", null],
	])("opens after all when the intent %s", async (_what, unknown) => {
		const {bot, world} = setup();
		world.flagsError = unknown;
		await bot.connect("token-1");
		Object.assign(world, {flagsError: null, flags: 0, loginErrors: [new Error("Used disallowed intents")]});
		expect(await bot.listen(true, true)).toBe(true);
		expect(world.gateways.map(({readsMessages}) => readsMessages)).toEqual([true, false]);
		expect(bot.status).toMatchObject({readsMessages: false, inbound: "listening"});
	});

	it("is asked for again with chat when Discord refused it for another reason", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");
		world.loginErrors = [new Error("gateway unavailable")];
		expect(await bot.listen(true, true)).toBe(false);
		expect(world.gateways).toHaveLength(1);
	});

	it("is replaced by one that reads messages when chat is wanted", async () => {
		const {bot, world, onGatewayLost} = setup();
		await bot.connect("token-1");
		await bot.listen(false, true);
		await bot.listen(true, true);
		expect(world.gateways.map(({readsMessages, destroyed}) => [readsMessages, destroyed]))
			.toEqual([[false, true], [true, false]]);
		expect(onGatewayLost).not.toHaveBeenCalled();
	});
});

describe("DiscordBot.send", () => {
	const card = {title: "Getting on track", description: "Build a locomotive.", icon: "iVBORw0KGgo="};
	const content = "[Nauvis] Ada unlocked an achievement! 🏆";
	async function withPermissions(canEmbed: boolean, canAttach: boolean) {
		const {bot, world} = setup();
		await bot.connect("token-1");
		vi.spyOn(bot, "inspector").mockReturnValue(async () => ({label: "chat", problems: [], canEmbed, canAttach}));
		return {bot, world};
	}

	it("sends one map on the first chunk and suppresses mentions in all chunks", async () => {
		const {bot, world} = await withPermissions(false, true);
		const message = `@everyone ${"abc ".repeat(600)}`;
		await bot.send(CHANNEL, message, {mapJpeg: Buffer.from("image")});
		expect(world.posts.length).toBeGreaterThan(1);
		expect(world.files).toEqual(["ping.jpg"]);
		for (const post of world.posts) { expect(post.body).toMatchObject({allowed_mentions: {parse: []}}); }
	});

	it("retries a refused map once as coordinates without an attachment", async () => {
		const {bot, world} = await withPermissions(false, true);
		world.rejectCard = true;
		await bot.send(CHANNEL, "(1, 2)", {mapJpeg: Buffer.from("image")});
		expect(world.posts.map(post => post.body)).toEqual([{content: "(1, 2)", allowed_mentions: {parse: []}}]);
	});

	const chat = "@everyone <:cr_a1:123456789012345678> Iron plate";
	it("drops a pending card when the route changes during Discord permission checks", async () => {
		const {bot, world} = await withPermissions(true, true);
		let routed = true;
		vi.mocked(bot.inspector).mockReturnValue(async () => {
			routed = false;
			return {label: "old", problems: [], canAttach: true, canEmbed: true};
		});
		expect(await bot.send(CHANNEL, chat, {researchIcon: card.icon}, () => routed)).toEqual({sent: 0});
		expect(world.posts).toEqual([]);
	});

	it("does not retry the text in a channel that was disabled after the attachment was refused", async () => {
		const {bot, world} = await withPermissions(true, true);
		world.rejectCard = true;
		const current = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
		expect(await bot.send(CHANNEL, chat, {researchIcon: card.icon}, current)).toEqual({sent: 0});
		expect(world.posts).toEqual([]);
	});

	it("sends item emojis inline without embeds, files, mentions or attachment permissions", async () => {
		const {bot, world} = await withPermissions(false, false);
		expect(await bot.send(CHANNEL, chat)).toEqual({sent: 1});
		expect(world.files).toEqual([]);
		expect(world.posts[0].body).toEqual({content: chat, allowed_mentions: {parse: []}});
	});

	it("attaches the research tile without repeating the templated content", async () => {
		const {bot, world} = await withPermissions(true, true);
		const research = "[Gleba] Mining productivity at level 6 has been researched";
		expect(await bot.send(CHANNEL, research, {researchIcon: card.icon})).toEqual({sent: 1});
		expect(world.files).toEqual(["research.png"]);
		expect(world.posts[0].body).toMatchObject({
			content: research, allowed_mentions: {parse: []},
			embeds: [{author: {name: "Research Complete", icon_url: "attachment://research.png"}}],
		});
	});

	it.each([[false, true], [true, false], [true, true]])(
		"keeps one plain research post when permissions are missing or revoked (%s, %s)", async (embed, attach) => {
			const {bot, world} = await withPermissions(embed, attach);
			world.rejectCard = true;
			const research = "Automation has been researched -test";
			expect(await bot.send(CHANNEL, research, {researchIcon: card.icon})).toEqual({sent: 1});
			expect(world.posts.map(post => post.body)).toEqual([{content: research, allowed_mentions: {parse: []}}]);
		}
	);

	it("posts an achievement with its local thumbnail and no mentions", async () => {
		const {bot, world} = await withPermissions(true, true);
		expect(await bot.send(CHANNEL, content, card)).toEqual({sent: 1});
		expect(world.files).toEqual(["achievement.png"]);
		expect(world.posts[0].body).toMatchObject({
			content, allowed_mentions: {parse: []},
			embeds: [{
				title: card.title, description: card.description, thumbnail: {url: "attachment://achievement.png"},
			}],
		});
	});

	it("keeps the card when attachments are disabled or no graphics are installed", async () => {
		for (const attach of [true, false]) {
			const {bot, world} = await withPermissions(true, attach);
			await bot.send(CHANNEL, content, attach ? {title: card.title} : card);
			expect(world.posts[0].body).toMatchObject({embeds: [{title: card.title}]});
			expect(world.posts[0].body).not.toHaveProperty("embeds.0.thumbnail");
			expect(world.files).toHaveLength(0);
		}
	});

	it.each([true, false])("sends one text fallback if Embed Links is missing or revoked (%s)", async changed => {
		const {bot, world} = await withPermissions(changed, false);
		world.rejectCard = changed;
		expect(await bot.send(CHANNEL, `${content} -test`, card)).toEqual({sent: 1});
		expect(world.posts).toEqual([{
			route: Routes.channelMessages(CHANNEL),
			body: {content: `${content} — Getting on track -test`, allowed_mentions: {parse: []}},
		}]);
	});

	it("posts a line to the channel, and notifies nobody with it", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");

		expect(await bot.send(CHANNEL, "  @everyone hi  ")).toEqual({sent: 1});
		expect(world.posts).toEqual([{
			route: Routes.channelMessages(CHANNEL),
			body: {content: "@everyone hi", allowed_mentions: {parse: []}},
		}]);
	});

	it("preserves internal newlines in one Discord post", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");
		const line = "01:12 UTC - <t:123:t>\n[Dev One] 💾 `_autosave2.zip`";
		expect(await bot.send(CHANNEL, line)).toEqual({sent: 1});
		expect(world.posts).toEqual([{
			route: Routes.channelMessages(CHANNEL), body: {content: line, allowed_mentions: {parse: []}},
		}]);
	});

	it("posts a long line in pieces", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");

		expect(await bot.send(CHANNEL, "word ".repeat(600))).toEqual({sent: 2});
		expect(world.posts).toHaveLength(2);
	});

	it("cuts a line that would fill the channel, and says so", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");
		expect(await bot.send(CHANNEL, "word ".repeat(12_000))).toEqual({sent: 6});
		expect(world.posts.at(-1)).toMatchObject({body: {content: "… (the rest of this line is too long)"}});
	});

	it("posts nothing for an empty line, and nothing while it is not connected", async () => {
		const {bot, world} = setup();
		expect(await bot.send(CHANNEL, "hi")).toEqual({sent: 0});

		await bot.connect("token-1");
		expect(await bot.send(CHANNEL, "   ")).toEqual({sent: 0});
		expect(world.posts).toEqual([]);
	});

	it("says that the channel refused the line, with why", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");
		world.postError = Object.assign(
			new Error("Missing Permissions"), {code: RESTJSONErrorCodes.MissingPermissions},
		);

		expect(await bot.send(CHANNEL, "hi")).toEqual({
			sent: 0, stopped: {kind: "refused", reason: "the bot is not allowed to send messages in it"},
		});
	});

	it("says that sending failed for any other reason", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");
		const error = new Error("socket hang up");
		world.postError = error;

		expect(await bot.send(CHANNEL, "hi")).toEqual({sent: 0, stopped: {kind: "failed", error}});
	});

	it("posts nothing once it is closed", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");
		await bot.close();

		expect(await bot.send(CHANNEL, "hi")).toEqual({sent: 0});
		expect(world.posts).toEqual([]);
	});
});

describe("DiscordBot.updateCommands", () => {
	const command = {name: "online", description: "Who is online", default_member_permissions: "0", options: []};

	it("puts them on the Discord server as the bot itself", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");
		expect(await bot.updateCommands("100000000000000001", [command], [], new AbortController().signal)).toBe(true);
		expect(world.posts).toEqual([{
			route: Routes.applicationGuildCommands("42", "100000000000000001"), body: command,
		}]);
	});

	it("does nothing while the bot is not connected", async () => {
		const {bot, world} = setup();
		expect(await bot.updateCommands("100000000000000001", [command], [], new AbortController().signal)).toBe(false);
		expect(world.posts).toEqual([]);
	});
});

describe("DiscordBot.listCommands", () => {
	const guild = "100000000000000001";
	const {signal} = new AbortController();

	it("says what the bot has on a Discord server, without what is in the menus of people and messages", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");
		world.commands = [
			{id: "7", name: "online", description: "Who is online", type: 1},
			{id: "8", name: "report", description: "", type: 3},
		];
		expect(await bot.listCommands(guild, signal)).toEqual(new Map([["online", "Who is online"]]));
	});

	it("does not know while the bot is not connected", async () => {
		expect(await setup().bot.listCommands(guild, signal)).toBeNull();
	});
});

describe("DiscordBot.listRoles", () => {
	const guild = "100000000000000001";

	it("lists the roles that somebody can be given, the highest first", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");
		world.roles = [
			{id: guild, name: "@everyone", position: 0, managed: false},
			{id: "2", name: "Helper", position: 1, managed: false},
			{id: "3", name: "Relay", position: 3, managed: true},
			{id: "4", name: "Moderator", position: 2, managed: false},
		];
		expect(await bot.listRoles(guild)).toEqual([{id: "4", name: "Moderator"}, {id: "2", name: "Helper"}]);
	});

	it("knows nothing when Discord cannot be asked", async () => {
		const {bot, logger} = setup();
		expect(await bot.listRoles(guild)).toBeNull();
		await bot.connect("token-1");
		expect(await bot.listRoles(guild)).toBeNull();
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("would not list the roles"));
	});

	it("does not ask for what is not the ID of a server", async () => {
		const {bot, world} = setup();
		await bot.connect("token-1");
		world.roles = [];
		expect(await bot.listRoles("1/../../users/@me")).toBeNull();
	});
});

describe("DiscordBot.findPeople", () => {
	const guild = "100000000000000001";
	const ada = {nick: "Ada", user: {
		id: "300000000000000003", username: "ada_l", global_name: "Ada Lovelace", avatar: "a1b2",
	}};

	async function asking(answer: (asked: string) => unknown) {
		const all = setup();
		await all.bot.connect("token-1");
		all.world.members = vi.fn(answer);
		return all;
	}

	it("searches by the start of a username, which nobody else can have, and leaves out bots", async () => {
		const {bot, world} = await asking(() => [
			ada, {user: {id: "5", username: "adbot", bot: true}}, {user: {id: "8", username: "Adam_Old"}},
			// Discord also finds these two, because they call themselves Ada.
			{nick: "Ada", user: {id: "6", username: "mallory"}},
			{user: {id: "7", username: "trent", global_name: "Ada"}},
		]);
		expect(await bot.findPeople(guild, "AD")).toEqual([
			{id: ada.user.id, username: "ada_l", avatar: "a1b2"},
			{id: "8", username: "Adam_Old", avatar: null},
		]);
		expect(world.members)
			.toHaveBeenCalledExactlyOnceWith(`/guilds/${guild}/members/search?query=AD&limit=100`);
		await bot.findPeople(guild, "a&limit=1000#x");
		expect(world.members).toHaveBeenLastCalledWith(
			`/guilds/${guild}/members/search?query=a%26limit%3D1000%23x&limit=100`,
		);
	});

	it("finds one person by Discord ID", async () => {
		const {bot, world} = await asking(() => ada);
		expect(await bot.findPeople(guild, ada.user.id)).toEqual([
			{id: ada.user.id, username: "ada_l", avatar: "a1b2"},
		]);
		expect(world.members).toHaveBeenCalledExactlyOnceWith(`/guilds/${guild}/members/${ada.user.id}?`);
	});

	it("finds nobody for the ID of somebody who is not there", async () => {
		const {bot} = await asking(() => {
			throw Object.assign(new Error("Unknown Member"), {code: RESTJSONErrorCodes.UnknownMember});
		});
		expect(await bot.findPeople(guild, ada.user.id)).toEqual([]);
	});

	it("knows nothing when Discord cannot be asked, or for what is not a server", async () => {
		const {bot, world, logger} = await asking(() => { throw new Error("Missing Access"); });
		expect(await bot.findPeople(guild, "ada")).toBeNull();
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Missing Access"));
		expect(await bot.findPeople("1/../2", "ada")).toBeNull();
		expect(world.members).toHaveBeenCalledTimes(1);
	});
});
