import {ApplicationFlags, RESTJSONErrorCodes, Routes, type Message} from "discord.js";
import {describe, expect, it, vi} from "vitest";

import {DiscordBot, type DiscordConnections, type GatewayClient} from "../../discord/bot.js";
import {parseChannelSetting, type ChannelId} from "../../lib/channels.js";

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

	constructor(private readonly loginError: Error | null) {}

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
		gateways: [] as FakeGateway[],
		/** What Discord answers when the bot asks who it is, in place of the bot. */
		meError: null as unknown,
		/** What Discord answers to every post, in place of taking it. */
		postError: null as unknown,
		/** One per gateway that is opened, in order: the login of that one fails with it. */
		loginErrors: [] as (Error | null)[],
		flags: ApplicationFlags.GatewayMessageContent as number,
	};

	const connections: DiscordConnections = {
		rest: (token) => {
			world.tokens.push(token);
			return {
				get: async (route) => {
					if (route === Routes.user("@me")) {
						if (world.meError) { throw world.meError; }
						return {id: "42", username: "Relay", avatar: "a1b2"};
					}
					if (route === "/applications/@me") { return {flags: world.flags}; }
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
			};
		},
		gateway: () => {
			const gateway = new FakeGateway(world.loginErrors.shift() ?? null);
			world.gateways.push(gateway);
			return gateway;
		},
	};

	return {world, connections};
}

function setup() {
	const {world, connections} = fakeDiscord();
	const logger = {info: vi.fn(), warn: vi.fn(), error: vi.fn()};
	const onMessage = vi.fn(async () => {});
	const onGatewayLost = vi.fn();
	const bot = new DiscordBot(logger, onMessage, onGatewayLost, connections);

	return {bot, world, logger, onMessage, onGatewayLost};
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

		const lines = [logger.info, logger.warn, logger.error].flatMap(log => log.mock.calls.flat());
		expect(lines.join("\n")).not.toContain("secret-token");
	});
});

describe("DiscordBot.refreshIntent", () => {
	it("finds the intent that was turned on since the bot connected", async () => {
		const {bot, world} = setup();
		world.flags = 0;
		await bot.connect("token-1");

		expect(await bot.refreshIntent()).toBe(false);

		world.flags = ApplicationFlags.GatewayMessageContentLimited;
		expect(await bot.refreshIntent()).toBe(true);
		expect(bot.status.readsMessages).toBe(true);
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

	it("hands over nothing once it is closed", async () => {
		const {bot, world, onMessage} = await listening();
		await bot.close();
		world.gateways[0].emit("messageCreate", written());

		await new Promise(resolve => setImmediate(resolve));
		expect(onMessage).not.toHaveBeenCalled();
		expect(world.gateways[0].destroyed).toBe(true);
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

	const links = {items: [
		{name: "Iron plate", icon: card.icon},
		{name: "Processing unit", icon: card.icon, quality: "Legendary", qualityIcon: card.icon},
		{name: "Gear", icon: card.icon, quality: "Rare"},
	]};
	const chat = "@everyone `Iron plate` `Processing unit · Legendary` `Gear · Rare`";
	it("drops linked items when the route changes during Discord permission checks", async () => {
		const {bot, world} = await withPermissions(true, true);
		let routed = true;
		vi.mocked(bot.inspector).mockReturnValue(async () => {
			routed = false;
			return {label: "old", problems: [], canAttach: true, canEmbed: true};
		});
		expect(await bot.send(CHANNEL, chat, links, () => routed)).toEqual({sent: 0});
		expect(world.posts).toEqual([]);
	});

	it("does not retry the text in a channel that was disabled after the attachment was refused", async () => {
		const {bot, world} = await withPermissions(true, true);
		world.rejectCard = true;
		const current = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
		expect(await bot.send(CHANNEL, chat, links, current)).toEqual({sent: 0});
		expect(world.posts).toEqual([]);
	});

	it("pairs exported item and quality icons in a single Discord post", async () => {
		const {bot, world} = await withPermissions(true, true);
		expect(await bot.send(CHANNEL, chat, links)).toEqual({sent: 1});
		expect(world.files).toEqual(["item-0.png", "item-1.png", "quality-1.png", "item-2.png"]);
		expect(world.posts[0].body).toMatchObject({
			content: chat, allowed_mentions: {parse: []},
			embeds: [
				{author: {name: "Iron plate", icon_url: "attachment://item-0.png"}},
				{author: {name: "Processing unit", icon_url: "attachment://item-1.png"},
					footer: {text: "Legendary", icon_url: "attachment://quality-1.png"}},
				{author: {name: "Gear"}, footer: {text: "Rare"}},
			],
		});
	});

	it.each([[true, false], [false, true], [true, true]])(
		"preserves the entire chat when item cards are unavailable or refused (%s, %s)", async (embed, attach) => {
			const {bot, world} = await withPermissions(embed, attach);
			world.rejectCard = true;
			await bot.send(CHANNEL, chat, links);
			expect(world.posts.map(post => post.body)).toEqual([{content: chat, allowed_mentions: {parse: []}}]);
		},
	);

	it("attaches the research tile without repeating the templated content", async () => {
		const {bot, world} = await withPermissions(true, true);
		const research = "[Gleba] Mining productivity at level 6 has been researched";
		expect(await bot.send(CHANNEL, research, {researchIcon: card.icon})).toEqual({sent: 1});
		expect(world.files).toEqual(["research.png"]);
		expect(world.posts[0].body).toMatchObject({
			content: research, allowed_mentions: {parse: []},
			embeds: [{author: {name: "Research finished", icon_url: "attachment://research.png"}}],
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
		const line = "01:12 UTC - <t:123:t>\n[Dev One] :floppy_disk: `_autosave2.zip`";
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
