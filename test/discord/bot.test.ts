import {
	ApplicationFlags, ChannelType, PermissionFlagsBits, RESTJSONErrorCodes, Routes,
} from "discord.js";
import {describe, expect, vi} from "vitest";

import {DiscordBot} from "../../discord/bot.js";
import {registration} from "../../discord/commands.js";
import {parseChannelSetting, type ChannelId} from "../../lib/channels.js";
import {mockLogger} from "../logger.js";
import {discordTest, refusal, Reply, type DiscordRequest, type FakeDiscord} from "./fakeDiscord.js";
import {discordMessage} from "./message.js";

/** A channel ID the way the plugin gets one: through the parser. */
function channelId(text: string): ChannelId {
	const setting = parseChannelSetting(text);
	if (setting.kind !== "channel") { throw new Error(`${text} is not a channel ID`); }

	return setting.id;
}

const CHANNEL = channelId("123456789012345678");
const NOT_ALLOWED = refusal(403, RESTJSONErrorCodes.MissingPermissions, "Missing Permissions");

const POSTS = Routes.channelMessages(CHANNEL);

const it = discordTest
	.extend("logger", () => mockLogger())
	.extend("onMessage", () => vi.fn(async () => {}))
	.extend("onGatewayLost", () => vi.fn())
	.extend("onCommand", () => vi.fn(async () => "Kicked."))
	.extend("bot", ({discord, logger, onMessage, onGatewayLost, onCommand}) => {
		discord.addBot();
		return new DiscordBot(logger, onMessage, onGatewayLost, undefined, {
			ours: () => true, use: onCommand, suggest: () => [],
		});
	})
	/** The lines that the channel took, and the names of their files. */
	.extend("world", {auto: true}, ({discord}) => {
		const world = {posts: [] as {route: string, body: unknown}[], files: [] as string[]};
		const take = ({route, body, files}: DiscordRequest) => {
			world.posts.push({route, body});
			world.files.push(...files);
			return {id: "1"};
		};
		discord.answer("POST", POSTS, take);
		/** The bot loses the right to post embeds and files. Text still arrives. */
		const refuseCards = () => discord.answer("POST", POSTS, request => (
			request.files.length || (request.body as {embeds?: unknown}).embeds ? NOT_ALLOWED : take(request)
		));
		return {...world, refuseCards};
	});

/** A line somebody wrote in the channel of these tests. */
const written = (over: Parameters<typeof discordMessage>[0] = {}) => discordMessage({channelId: CHANNEL, ...over});

/** Somebody used a command, as discord.js hands it over. */
const usedCommand = () => ({
	isChatInputCommand: () => true, isAutocomplete: () => false, commandName: "kick", guildId: "1", member: null,
	user: {id: "2", username: "ada", bot: false}, options: {getString: () => null, data: []},
	deferReply: vi.fn(), editReply: vi.fn(),
});

describe("DiscordBot.connect", () => {
	it("is connected as the bot Discord names, and reads messages with the intent", async ({bot, discord}) => {
		expect(await bot.connect("token-1")).toBe(true);
		expect(discord.requests.map(({token}) => token)).toEqual(["token-1", "token-1"]);
		expect(bot.status).toMatchObject({
			state: "connected", name: "Relay", userId: "42", avatar: "a1b2", readsMessages: true, inbound: "off",
		});
	});

	it("has no token to try when none is stored", async ({bot, discord}) => {
		expect(await bot.connect(undefined)).toBe(false);
		expect(bot.status.state).toBe("no_token");
		expect(discord.requests).toEqual([]);
	});

	it("is refused when Discord does not know the token", async ({bot, discord}) => {
		discord.answer("GET", Routes.user("@me"), refusal(401, 0, "401: Unauthorized"));

		expect(await bot.connect("bad")).toBe(false);
		expect(bot.status.state).toBe("refused");
	});

	it("is unreachable when Discord fails for any other reason, which says nothing about the token", async (
		{bot, discord},
	) => {
		discord.answer("GET", Routes.user("@me"), new Error("getaddrinfo ENOTFOUND discord.com"));

		expect(await bot.connect("token-1")).toBe(false);
		expect(bot.status.state).toBe("unreachable");
	});

	it("says that the Message Content intent is missing", async ({bot, logger, discord}) => {
		discord.addBot(0);

		expect(await bot.connect("token-1")).toBe(true);
		expect(bot.status.readsMessages).toBe(false);
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Message Content intent"));
	});

	it("never writes the token to the log", async ({bot, logger, discord}) => {
		discord.loginErrors.push(new Error("login failed"));
		await bot.connect("secret-token");
		await bot.listen(true);

		const lines = [logger.verbose, logger.info, logger.warn, logger.error].flatMap(log => log.mock.calls.flat());
		expect(lines.join("\n")).not.toContain("secret-token");
	});
});

describe("DiscordBot.refreshIntent", () => {
	it("finds the intent that was turned on since the bot connected", async ({bot, logger, discord}) => {
		discord.addBot(0);
		await bot.connect("token-1");

		expect(await bot.refreshIntent()).toBe(false);

		discord.addBot(ApplicationFlags.GatewayMessageContentLimited);
		expect(await bot.refreshIntent()).toBe(true);
		expect(bot.status.readsMessages).toBe(true);
		const update = expect.stringContaining("now has the Message Content intent");
		expect(logger.verbose).toHaveBeenCalledExactlyOnceWith(update);
		expect(logger.info).not.toHaveBeenCalledWith(update);
	});

	it("asks nothing while the bot has the intent", async ({bot}) => {
		await bot.connect("token-1");

		expect(await bot.refreshIntent()).toBe(false);
	});
});

describe("DiscordBot.listen", () => {
	it("opens a gateway with the token Discord took", async ({bot, discord}) => {
		await bot.connect("token-1");

		expect(await bot.listen(true)).toBe(true);
		expect(discord.gateways).toHaveLength(1);
		expect(discord.gateways[0].loggedInWith).toBe("token-1");
		expect(bot.status.inbound).toBe("listening");
	});

	it("opens one gateway, however often it is asked to", async ({bot, discord}) => {
		await bot.connect("token-1");
		await Promise.all([bot.listen(true), bot.listen(true)]);
		await bot.listen(true);

		expect(discord.gateways).toHaveLength(1);
	});

	it("opens nothing while the bot is not connected", async ({bot, discord}) => {
		await bot.connect(undefined);

		expect(await bot.listen(true)).toBe(true);
		expect(discord.gateways).toHaveLength(0);
		expect(bot.status.inbound).toBe("off");
	});

	it("says when Discord would not open the gateway, and opens it when asked again", async (
		{bot, logger, discord},
	) => {
		discord.loginErrors.push(new Error("gateway unavailable"));
		await bot.connect("token-1");

		expect(await bot.listen(true)).toBe(false);
		expect(bot.status).toMatchObject({state: "connected", inbound: "down"});
		expect(discord.gateways[0].destroyed).toBe(true);
		expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("gateway login failed"));

		expect(await bot.listen(true)).toBe(true);
		expect(bot.status.inbound).toBe("listening");
	});

	it("closes the gateway when nothing is to be received", async ({bot, onGatewayLost, discord}) => {
		await bot.connect("token-1");
		await bot.listen(true);

		expect(await bot.listen(false)).toBe(true);
		expect(discord.gateways[0].destroyed).toBe(true);
		expect(bot.status.inbound).toBe("off");

		// discord.js says this for a gateway that was closed on purpose too.
		discord.gateways[0].emit("shardDisconnect");
		expect(onGatewayLost).not.toHaveBeenCalled();
	});

	it("says when an open gateway is gone for good", async ({bot, onGatewayLost, discord}) => {
		await bot.connect("token-1");
		await bot.listen(true);

		discord.gateways[0].emit("shardDisconnect");

		expect(onGatewayLost).toHaveBeenCalledTimes(1);
		expect(bot.status.inbound).toBe("down");
		expect(discord.gateways[0].destroyed).toBe(true);

		// It is opened again when the controller asks.
		expect(await bot.listen(true)).toBe(true);
		expect(discord.gateways).toHaveLength(2);
		expect(bot.status.inbound).toBe("listening");
	});

	it("drops the gateway of the old token when another one is stored", async ({bot, discord}) => {
		await bot.connect("token-1");
		await bot.listen(true);

		await bot.connect("token-2");

		expect(discord.gateways[0].destroyed).toBe(true);
		expect(bot.status.inbound).toBe("off");

		await bot.listen(true);
		expect(discord.gateways[1].loggedInWith).toBe("token-2");
	});
});

describe("DiscordBot dashboard lookups", () => {
	const GUILD = "223456789012345678";
	const ids = ["323456789012345678", "423456789012345678", "523456789012345678"].map(channelId);

	/** A server with these channels. The bot has the roles in `answers`, of which role 77 may read and send. */
	async function connected(bot: DiscordBot, discord: FakeDiscord) {
		const answers = {roles: [] as string[], failGuild: false};
		const permissions = String(PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages);
		const guild = {id: GUILD, name: "Demo", owner_id: "1", roles: [
			{id: GUILD, permissions: "0"}, {id: "77", permissions},
		]};
		discord.answer("GET", Routes.guild(GUILD), () => (
			answers.failGuild ? refusal(503, 0, "Service Unavailable") : guild
		));
		discord.answer("GET", Routes.guildMember(GUILD, "42"), () => ({roles: answers.roles}));
		discord.answer("GET", Routes.guildChannels(GUILD), []);
		discord.answer("GET", Routes.guildActiveThreads(GUILD), {threads: []});
		for (const id of ids) {
			discord.answer("GET", Routes.channel(id), {
				id, guild_id: GUILD, type: ChannelType.GuildText, name: "chat",
			});
		}
		await bot.connect("token");
		const asked = () => discord.routes("GET");
		const server = () => asked().filter(route => (
			route === `/guilds/${GUILD}` || route.startsWith(`/guilds/${GUILD}/members/`)
		));
		return {asked, answers, server};
	}

	it("reads a server once for all the channels and lists of one page load", async ({bot, discord}) => {
		const {asked, answers, server} = await connected(bot, discord);
		answers.roles = ["77"];
		const checks = await Promise.all(ids.map(id => bot.checkChannel(id)));
		await bot.listChannels(GUILD);
		expect(checks.map(check => check.verdict)).toEqual(["ok", "ok", "ok"]);
		expect(server()).toHaveLength(2);
		expect(asked().filter(route => route.startsWith("/channels/"))).toHaveLength(3);
	});

	it("notices a new role when the page is refreshed, and always asks about the channel itself", async (
		{bot, discord},
	) => {
		vi.useFakeTimers();
		try {
			const {asked, answers} = await connected(bot, discord);
			expect((await bot.checkChannel(ids[0])).verdict).toBe("refused");
			answers.roles = ["77"];
			vi.advanceTimersByTime(1_000);
			expect((await bot.checkChannel(ids[0])).verdict).toBe("ok");
			await bot.checkChannel(ids[0]);
			expect(asked().filter(route => route.startsWith("/channels/"))).toHaveLength(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it("asks again after a failed server lookup or a new token", async ({bot, discord}) => {
		vi.useFakeTimers();
		try {
			const {answers, server} = await connected(bot, discord);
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

describe("DiscordBot.checkInvite", () => {
	it("asks Discord where the link leads, with the number of members", async ({bot, discord}) => {
		discord.answer("GET", Routes.invite("abc123"), {
			type: 0, code: "abc123", expires_at: null, guild: {id: "802", name: "Guild", icon: null},
			channel: {id: "1", name: "welcome", type: ChannelType.GuildText},
			approximate_member_count: 120, approximate_presence_count: 14,
		});
		await bot.connect("token-1");

		expect(await bot.checkInvite("https://discord.gg/abc123")).toMatchObject({
			verdict: "ok", place: {guildName: "Guild", channelName: "welcome"}, members: 120, online: 14,
		});
		expect(discord.requests.at(-1)).toMatchObject({route: "/invites/abc123", query: "with_counts=true"});
	});

	it("says that Discord does not know the link", async ({bot, discord}) => {
		discord.answer("GET", Routes.invite("gone"), refusal(404, RESTJSONErrorCodes.UnknownInvite, "Unknown Invite"));
		await bot.connect("token-1");

		expect(await bot.checkInvite("gone")).toMatchObject({verdict: "refused", problems: ["it does not exist"]});
	});
});

describe("DiscordBot receiving", () => {
	const listening = async (bot: DiscordBot) => {
		await bot.connect("token-1");
		await bot.listen(true);
	};

	it("hands over a line somebody wrote in a server", async ({bot, onMessage, discord}) => {
		await listening(bot);
		discord.gateways[0].emit("messageCreate", written());

		await vi.waitFor(() => expect(onMessage).toHaveBeenCalledTimes(1));
		expect(onMessage).toHaveBeenCalledWith({channelId: CHANNEL, authorName: "Ada", content: "hello"});
	});

	it("reports a failed inbound handler without repeating the message", async ({bot, discord, onMessage, logger}) => {
		await listening(bot);
		onMessage.mockRejectedValueOnce(new Error("Rejected private line"));
		discord.gateways[0].emit("messageCreate", written({content: "private line"}));
		await vi.waitFor(() => expect(logger.error).toHaveBeenCalled());
		expect(logger.error).toHaveBeenCalledExactlyOnceWith(
			"[Chat Relay] Failed to process an incoming Discord message.",
		);
	});

	it.for([
		["a line by a bot, which is how its own lines do not come back", {author: {bot: true, username: "Relay"}}],
		["a direct message", {inGuild: () => false}],
		["a line Discord wrote itself", {system: true}],
		["a line without text", {content: ""}],
	] as const)("hands over nothing for %s", async ([, over], {bot, onMessage, discord}) => {
		await listening(bot);
		discord.gateways[0].emit("messageCreate", written(over));
		expect(onMessage).not.toHaveBeenCalled();
		// The gateway hands a line over at once, so the first one is not still on its way.
		discord.gateways[0].emit("messageCreate", written({cleanContent: "after it"}));
		expect(onMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({content: "after it"}));
	});

	it("removing a token disconnects both directions and ignores late gateway events", async (
		{bot, world, onMessage, discord},
	) => {
		await listening(bot);
		// An open gateway hands a line over at once. A late one that is ignored is therefore not still on its way.
		discord.gateways[0].emit("messageCreate", written());
		expect(onMessage).toHaveBeenCalledOnce();
		await bot.connect(undefined);

		expect(discord.gateways[0].destroyed).toBe(true);
		expect(bot.status).toMatchObject({state: "no_token", inbound: "off"});
		expect(await bot.send(CHANNEL, "hi")).toEqual({sent: 0});
		expect(world.posts).toEqual([]);
		discord.gateways[0].emit("messageCreate", written());
		expect(onMessage).toHaveBeenCalledOnce();
	});

	it("answers a command, and none from a gateway that was replaced", async ({bot, discord, onCommand}) => {
		await listening(bot);
		const interaction = usedCommand();
		discord.gateways[0].emit("interactionCreate", interaction);
		await vi.waitFor(() => expect(interaction.editReply).toHaveBeenCalledTimes(1));
		await bot.connect("token-2");
		await bot.listen(true);
		discord.gateways[0].emit("interactionCreate", interaction);
		// Both take the same steps, so the late one would be answered before this one.
		const next = usedCommand();
		const answered = new Promise(resolve => { next.editReply.mockImplementationOnce(resolve); });
		discord.gateways[1].emit("interactionCreate", next);
		await answered;
		expect(onCommand).toHaveBeenCalledTimes(2);
		expect(interaction.editReply).toHaveBeenCalledTimes(1);
	});

	it("logs an answer that Discord did not take", async ({bot, discord, logger}) => {
		await listening(bot);
		discord.gateways[0].emit("interactionCreate", {
			...usedCommand(), deferReply: async () => { throw new Error("Unknown interaction"); },
		});
		await vi.waitFor(() => expect(logger.error).toHaveBeenCalledTimes(1));
		expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("Unknown interaction"));
	});

	it("hands over nothing once it is closed", async ({bot, onMessage, discord}) => {
		await listening(bot);
		// An open gateway hands a line over at once. One that is ignored is therefore not still on its way.
		discord.gateways[0].emit("messageCreate", written());
		expect(onMessage).toHaveBeenCalledOnce();
		await bot.close();
		discord.gateways[0].emit("messageCreate", written());
		expect(onMessage).toHaveBeenCalledOnce();
		expect(discord.gateways[0].destroyed).toBe(true);
	});
});

describe("The gateway for commands", () => {
	it("does not need the Message Content intent, and reads no chat", async ({bot, discord, onMessage}) => {
		discord.addBot(0);
		await bot.connect("token-1");
		expect(await bot.listen(false, true)).toBe(true);
		expect(discord.gateways.map(({readsMessages}) => readsMessages)).toEqual([false]);
		discord.gateways[0].emit("messageCreate", written());
		expect(onMessage).not.toHaveBeenCalled();
		// The same line arrives at once when a gateway reads chat.
		discord.addBot();
		await bot.refreshIntent();
		await bot.listen(true, true);
		discord.gateways[1].emit("messageCreate", written());
		expect(onMessage).toHaveBeenCalledOnce();
	});

	it("still opens when chat is wanted too and the intent is missing", async ({bot, discord}) => {
		discord.addBot(0);
		await bot.connect("token-1");
		await bot.listen(true, true);
		expect(discord.gateways.map(({readsMessages}) => readsMessages)).toEqual([false]);
	});

	it.for([
		["was unknown", new Error("Discord hiccup")],
		["was taken away later", null],
	] as const)("opens after all when the intent %s", async ([, unknown], {bot, discord}) => {
		if (unknown) { discord.answerOnce("GET", "/applications/@me", unknown); }
		await bot.connect("token-1");
		discord.addBot(0);
		discord.loginErrors.push(new Error("Used disallowed intents"));
		expect(await bot.listen(true, true)).toBe(true);
		expect(discord.gateways.map(({readsMessages}) => readsMessages)).toEqual([true, false]);
		expect(bot.status).toMatchObject({readsMessages: false, inbound: "listening"});
	});

	it("is asked for again with chat when Discord refused it for another reason", async ({bot, discord}) => {
		await bot.connect("token-1");
		discord.loginErrors.push(new Error("gateway unavailable"));
		expect(await bot.listen(true, true)).toBe(false);
		expect(discord.gateways).toHaveLength(1);
	});

	it("is replaced by one that reads messages when chat is wanted", async ({bot, discord, onGatewayLost}) => {
		await bot.connect("token-1");
		await bot.listen(false, true);
		await bot.listen(true, true);
		expect(discord.gateways.map(({readsMessages, destroyed}) => [readsMessages, destroyed]))
			.toEqual([[false, true], [true, false]]);
		expect(onGatewayLost).not.toHaveBeenCalled();
	});
});

describe("DiscordBot.send", () => {
	const card = {title: "Getting on track", description: "Build a locomotive.", icon: "iVBORw0KGgo="};
	const content = "[Nauvis] Ada unlocked an achievement! 🏆";
	async function withPermissions(bot: DiscordBot, canEmbed: boolean, canAttach: boolean) {
		await bot.connect("token-1");
		const access = {label: "chat", problems: [], canEmbed, canAttach};
		vi.spyOn(bot, "inspector").mockReturnValue(async () => access);
	}

	it("sends one map on the first chunk and suppresses mentions in all chunks", async ({bot, world}) => {
		await withPermissions(bot, false, true);
		const message = `@everyone ${"abc ".repeat(600)}`;
		await bot.send(CHANNEL, message, {mapJpeg: Buffer.from("image")});
		expect(world.posts.length).toBeGreaterThan(1);
		expect(world.files).toEqual(["ping.jpg"]);
		for (const post of world.posts) { expect(post.body).toMatchObject({allowed_mentions: {parse: []}}); }
	});

	it("retries a refused map once as coordinates without an attachment", async ({bot, world}) => {
		await withPermissions(bot, false, true);
		world.refuseCards();
		await bot.send(CHANNEL, "(1, 2)", {mapJpeg: Buffer.from("image")});
		expect(world.posts.map(post => post.body)).toEqual([{content: "(1, 2)", allowed_mentions: {parse: []}}]);
	});

	const chat = "@everyone <:cr_a1:123456789012345678> Iron plate";
	it("drops a pending card when the route changes during Discord permission checks", async ({bot, world}) => {
		await withPermissions(bot, true, true);
		let routed = true;
		vi.mocked(bot.inspector).mockReturnValue(async () => {
			routed = false;
			return {label: "old", problems: [], canAttach: true, canEmbed: true};
		});
		expect(await bot.send(CHANNEL, chat, {researchIcon: card.icon}, () => routed)).toEqual({sent: 0});
		expect(world.posts).toEqual([]);
	});

	it("does not retry the text in a channel that was disabled after the attachment was refused", async (
		{bot, world},
	) => {
		await withPermissions(bot, true, true);
		world.refuseCards();
		const current = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
		expect(await bot.send(CHANNEL, chat, {researchIcon: card.icon}, current)).toEqual({sent: 0});
		expect(world.posts).toEqual([]);
	});

	it("sends item emojis inline without embeds, files, mentions or attachment permissions", async ({bot, world}) => {
		await withPermissions(bot, false, false);
		expect(await bot.send(CHANNEL, chat)).toEqual({sent: 1});
		expect(world.files).toEqual([]);
		expect(world.posts[0].body).toEqual({content: chat, allowed_mentions: {parse: []}});
	});

	it("shows research as the main image without repeating the templated content", async ({bot, world}) => {
		await withPermissions(bot, true, true);
		const research = "[Gleba] Mining productivity at level 6 has been researched";
		expect(await bot.send(CHANNEL, research, {researchIcon: card.icon})).toEqual({sent: 1});
		expect(world.files).toEqual(["research.png"]);
		expect(world.posts[0].body).toEqual({
			content: research, allowed_mentions: {parse: []},
			embeds: [{
				title: "Research Complete", color: 0x59b8ec, image: {url: "attachment://research.png"},
			}],
		});
	});

	it.for([[false, true], [true, false], [true, true]])(
		"keeps one plain research post when permissions are missing or revoked (%s, %s)", async (
			[embed, attach], {bot, world},
		) => {
			await withPermissions(bot, embed, attach);
			world.refuseCards();
			const research = "Automation has been researched -test";
			expect(await bot.send(CHANNEL, research, {researchIcon: card.icon})).toEqual({sent: 1});
			expect(world.posts.map(post => post.body)).toEqual([{content: research, allowed_mentions: {parse: []}}]);
		}
	);

	it("posts an achievement with its local thumbnail and no mentions", async ({bot, world}) => {
		await withPermissions(bot, true, true);
		expect(await bot.send(CHANNEL, content, card)).toEqual({sent: 1});
		expect(world.files).toEqual(["achievement.png"]);
		expect(world.posts[0].body).toMatchObject({
			content, allowed_mentions: {parse: []},
			embeds: [{
				title: card.title, description: card.description, thumbnail: {url: "attachment://achievement.png"},
			}],
		});
	});

	it("keeps the card when attachments are disabled or no graphics are installed", async ({bot, world}) => {
		for (const attach of [true, false]) {
			world.posts.length = 0;
			await withPermissions(bot, true, attach);
			await bot.send(CHANNEL, content, attach ? {title: card.title} : card);
			expect(world.posts[0].body).toMatchObject({embeds: [{title: card.title}]});
			expect(world.posts[0].body).not.toHaveProperty("embeds.0.thumbnail");
			expect(world.files).toHaveLength(0);
		}
	});

	it.for([true, false])("sends one text fallback if Embed Links is missing or revoked (%s)", async (
		changed, {bot, world},
	) => {
		await withPermissions(bot, changed, false);
		if (changed) { world.refuseCards(); }
		expect(await bot.send(CHANNEL, `${content} -test`, card)).toEqual({sent: 1});
		expect(world.posts).toEqual([{
			route: POSTS,
			body: {content: `${content} — Getting on track -test`, allowed_mentions: {parse: []}},
		}]);
	});

	it("posts a line to the channel, and notifies nobody with it", async ({bot, world}) => {
		await bot.connect("token-1");

		expect(await bot.send(CHANNEL, "  @everyone hi  ")).toEqual({sent: 1});
		expect(world.posts).toEqual([{
			route: POSTS,
			body: {content: "@everyone hi", allowed_mentions: {parse: []}},
		}]);
	});

	it("preserves internal newlines in one Discord post", async ({bot, world}) => {
		await bot.connect("token-1");
		const line = "01:12 UTC - <t:123:t>\n[Dev One] 💾 `_autosave2.zip`";
		expect(await bot.send(CHANNEL, line)).toEqual({sent: 1});
		expect(world.posts).toEqual([{
			route: POSTS, body: {content: line, allowed_mentions: {parse: []}},
		}]);
	});

	it("posts a long line in pieces", async ({bot, world}) => {
		await bot.connect("token-1");

		expect(await bot.send(CHANNEL, "word ".repeat(600))).toEqual({sent: 2});
		expect(world.posts).toHaveLength(2);
	});

	it("cuts a line that would fill the channel, and says so", async ({bot, world}) => {
		await bot.connect("token-1");
		expect(await bot.send(CHANNEL, "word ".repeat(12_000))).toEqual({sent: 6});
		expect(world.posts.at(-1)).toMatchObject({body: {content: "… (the rest of this line is too long)"}});
	});

	it("posts nothing for an empty line, and nothing while it is not connected", async ({bot, world}) => {
		expect(await bot.send(CHANNEL, "hi")).toEqual({sent: 0});

		await bot.connect("token-1");
		expect(await bot.send(CHANNEL, "   ")).toEqual({sent: 0});
		expect(world.posts).toEqual([]);
	});

	it("says that the channel refused the line, with why", async ({bot, discord}) => {
		await bot.connect("token-1");
		discord.answer("POST", POSTS, NOT_ALLOWED);

		expect(await bot.send(CHANNEL, "hi")).toEqual({
			sent: 0, stopped: {kind: "refused", reason: "the bot is not allowed to send messages in it"},
		});
	});

	it("says that sending failed for any other reason", async ({bot, discord}) => {
		await bot.connect("token-1");
		const error = new Error("socket hang up");
		discord.answer("POST", POSTS, error);

		expect(await bot.send(CHANNEL, "hi")).toEqual({sent: 0, stopped: {kind: "failed", error}});
	});

	it("posts nothing once it is closed", async ({bot, world}) => {
		await bot.connect("token-1");
		await bot.close();

		expect(await bot.send(CHANNEL, "hi")).toEqual({sent: 0});
		expect(world.posts).toEqual([]);
	});
});

describe("DiscordBot.updateCommands", () => {
	const route = Routes.applicationGuildCommands("42", "100000000000000001");
	const command = {name: "online", description: "Who is online", default_member_permissions: "0", options: []};

	it("retires the command session as soon as a new connection is requested", async ({bot, discord}) => {
		await bot.connect("token-1");
		const session = bot.commandSession;
		bot.markConnecting();
		discord.answer("GET", route, []);
		discord.answer("POST", route, {id: "7"});
		const {signal} = new AbortController();
		expect(bot.commandSession).not.toBe(session);
		expect(await bot.listCommands("100000000000000001", signal)).toBeNull();
		expect(await bot.updateCommands("100000000000000001", [command], [], signal)).toBe(false);
		expect(discord.routes("POST")).toEqual([]);
	});

	it("stops a pending deletion when the bot changes during the inventory check", async ({bot, discord}) => {
		const guild = "100000000000000001";
		await bot.connect("token-1");
		discord.answer("GET", route, () => {
			bot.markConnecting();
			return [{id: "7", name: "old", description: "old", type: 1}];
		});
		discord.answer("DELETE", Routes.applicationGuildCommand("42", guild, "7"), new Reply(204));
		const {signal} = new AbortController();
		await expect(bot.updateCommands(guild, [], ["old"], signal)).rejects.toThrow();
		expect(discord.routes("DELETE")).toEqual([]);
	});

	it("puts them on the Discord server as the bot itself", async ({bot, discord}) => {
		discord.answer("POST", route, {id: "7"});
		await bot.connect("token-1");
		expect(await bot.updateCommands("100000000000000001", [command], [], new AbortController().signal)).toBe(true);
		expect(discord.requests.filter(request => request.method === "POST"))
			.toMatchObject([{route, body: command, token: "token-1"}]);
	});

	it("sends server choices and parameters, then removes only the named chat command", async ({bot, discord}) => {
		await bot.connect("token-1");
		const guild = "100000000000000001";
		const wanted = registration("reward", {
			enabled: true, description: "Reward a player", guild, servers: [1, 2], allServers: false,
			run: "/reward", roles: [], people: [], parameters: [
				{name: "recipient", description: "Player", type: "player"},
				{name: "amount", description: "Points", type: "number"},
			],
		}, new Map([[1, "Alpha"], [2, "Bravo"]]));
		discord.answer("POST", route, {id: "7"});
		discord.answer("GET", route, [
			{id: "7", name: "reward", type: 1}, {id: "8", name: "old", type: 1}, {id: "9", name: "old", type: 3},
		]);
		const old = Routes.applicationGuildCommand("42", guild, "8");
		discord.answer("DELETE", old, new Reply(204));
		expect(await bot.updateCommands(guild, [wanted], ["old"], new AbortController().signal)).toBe(true);
		expect(discord.requests.filter(request => request.method === "POST")).toMatchObject([{route, body: wanted}]);
		expect(discord.routes("DELETE")).toEqual([old]);
	});

	it("does nothing while the bot is not connected", async ({bot, discord}) => {
		expect(await bot.updateCommands("100000000000000001", [command], [], new AbortController().signal)).toBe(false);
		expect(discord.requests).toEqual([]);
	});
});

describe("DiscordBot.listCommands", () => {
	const guild = "100000000000000001";
	const {signal} = new AbortController();

	it("says what the bot has on a Discord server, without what is in the menus of people and messages", async (
		{bot, discord},
	) => {
		await bot.connect("token-1");
		discord.answer("GET", Routes.applicationGuildCommands("42", guild), [
			{id: "7", name: "online", description: "Who is online", type: 1},
			{id: "8", name: "report", description: "", type: 3},
		]);
		expect(await bot.listCommands(guild, signal)).toEqual(new Map([["online", "Who is online"]]));
	});

	it("does not know while the bot is not connected", async ({bot}) => {
		expect(await bot.listCommands(guild, signal)).toBeNull();
	});
});

describe("DiscordBot.listRoles", () => {
	const guild = "100000000000000001";

	it("lists the roles that somebody can be given, the highest first", async ({bot, discord}) => {
		await bot.connect("token-1");
		discord.answer("GET", Routes.guildRoles(guild), [
			{id: guild, name: "@everyone", position: 0, managed: false},
			{id: "2", name: "Helper", position: 1, managed: false},
			{id: "3", name: "Relay", position: 3, managed: true},
			{id: "4", name: "Moderator", position: 2, managed: false},
		]);
		expect(await bot.listRoles(guild)).toEqual([{id: "4", name: "Moderator"}, {id: "2", name: "Helper"}]);
	});

	it("knows nothing when Discord cannot be asked", async ({bot, discord, logger}) => {
		expect(await bot.listRoles(guild)).toBeNull();
		await bot.connect("token-1");
		discord.answer("GET", Routes.guildRoles(guild), new Error("Unavailable"));
		expect(await bot.listRoles(guild)).toBeNull();
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("would not list the roles"));
	});

	it("does not ask for what is not the ID of a server", async ({bot, discord}) => {
		await bot.connect("token-1");
		const before = discord.requests.length;
		expect(await bot.listRoles("1/../../users/@me")).toBeNull();
		expect(discord.requests).toHaveLength(before);
	});
});

describe("DiscordBot.findPeople", () => {
	const guild = "100000000000000001";
	const ada = {nick: "Ada", user: {
		id: "300000000000000003", username: "ada_l", global_name: "Ada Lovelace", avatar: "a1b2",
	}};

	it("searches by the start of a username, which nobody else can have, and leaves out bots", async (
		{bot, discord},
	) => {
		await bot.connect("token-1");
		const search = Routes.guildMembersSearch(guild);
		discord.answer("GET", search, [
			ada, {user: {id: "5", username: "adbot", bot: true}}, {user: {id: "8", username: "Adam_Old"}},
			// Discord also finds these two, because they call themselves Ada.
			{nick: "Ada", user: {id: "6", username: "mallory"}},
			{user: {id: "7", username: "trent", global_name: "Ada"}},
		]);
		expect(await bot.findPeople(guild, "AD")).toEqual([
			{id: ada.user.id, username: "ada_l", avatar: "a1b2"},
			{id: "8", username: "Adam_Old", avatar: null},
		]);
		const queries = () => discord.requests.filter(({route}) => route === search).map(({query}) => query);
		expect(queries()).toEqual(["query=AD&limit=100"]);
		await bot.findPeople(guild, "a&limit=1000#x");
		expect(queries()).toEqual(["query=AD&limit=100", "query=a%26limit%3D1000%23x&limit=100"]);
	});

	it("finds one person by Discord ID", async ({bot, discord}) => {
		await bot.connect("token-1");
		const route = Routes.guildMember(guild, ada.user.id);
		discord.answer("GET", route, ada);
		expect(await bot.findPeople(guild, ada.user.id)).toEqual([
			{id: ada.user.id, username: "ada_l", avatar: "a1b2"},
		]);
		expect(discord.requests.filter(request => request.route === route)).toMatchObject([{query: ""}]);
	});

	it("finds nobody for the ID of somebody who is not there", async ({bot, discord}) => {
		await bot.connect("token-1");
		discord.answer("GET", Routes.guildMember(guild, ada.user.id),
			refusal(404, RESTJSONErrorCodes.UnknownMember, "Unknown Member"));
		expect(await bot.findPeople(guild, ada.user.id)).toEqual([]);
	});

	it("knows nothing when Discord cannot be asked, or for what is not a server", async ({bot, discord, logger}) => {
		await bot.connect("token-1");
		const search = Routes.guildMembersSearch(guild);
		discord.answer("GET", search, new Error("Missing Access"));
		expect(await bot.findPeople(guild, "ada")).toBeNull();
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Missing Access"));
		expect(await bot.findPeople("1/../2", "ada")).toBeNull();
		expect(discord.routes("GET").filter(route => route === search)).toHaveLength(1);
	});
});
