import {OverwriteType, PermissionFlagsBits, Routes} from "discord.js";
import {describe, expect} from "vitest";

import {
	ChannelInspector, channelFailure, checkChannel, describeAccess, hasMessageContentIntent, listServers,
	usableChannels, type GuildPermissions, type ListedChannel, type Overwrite,
} from "../../discord/access.js";
import {DISCORD_JS} from "../../discord/bot.js";
import {parseChannelSetting, type ChannelId} from "../../lib/channels.js";
import {discordTest, refusal} from "./fakeDiscord.js";

const {SendMessages, SendMessagesInThreads, ViewChannel} = PermissionFlagsBits;

/** A channel ID the way the plugin gets one: through the parser. */
function channelId(text: string): ChannelId {
	const setting = parseChannelSetting(text);
	if (setting.kind !== "channel") { throw new Error(`${text} is not a channel ID`); }

	return setting.id;
}

const A = channelId("123456789012345678");
const B = channelId("223456789012345678");
const GUILD = "323456789012345678";
const BOT = "423456789012345678";

const overwrite = (
	id: string,
	type: OverwriteType,
	{allow = 0n, deny = 0n}: {allow?: bigint, deny?: bigint},
): Overwrite => ({id, type, allow: String(allow), deny: String(deny)});

/** A server that somebody else owns, where @everyone has the given permissions. */
const guild = (everyone: bigint): GuildPermissions & {name: string} => ({
	id: GUILD,
	name: "Guild",
	owner_id: "523456789012345678",
	roles: [{id: GUILD, permissions: String(everyone)}],
});

/** Where `textChannel()` is, as the inspector reports it. The fake server has no icon. */
const PLACE = {channelName: "chat", kind: "text", guildId: GUILD, guildName: "Guild", guildIcon: null};

const UNKNOWN = refusal(404, 10003, "Unknown Channel");

const it = discordTest
	.extend("rest", () => DISCORD_JS.rest("token"))
	/** Looks into a Discord that knows the given channels, one server, and the bot as a member without roles. */
	.extend("open", ({discord, rest}) => (
		channels: Partial<Record<ChannelId, object>>, everyone: bigint = ViewChannel | SendMessages,
	) => {
		discord.answer("GET", Routes.guild(GUILD), guild(everyone));
		discord.answer("GET", Routes.guildMember(GUILD, BOT), {roles: []});
		for (const id of [A, B]) { discord.answer("GET", Routes.channel(id), channels[id] ?? UNKNOWN); }
		return new ChannelInspector(rest, BOT);
	});

const textChannel = (extra: Record<string, unknown> = {}) => (
	{type: 0, name: "chat", guild_id: GUILD, permission_overwrites: [], ...extra}
);
const thread = (parent: string) => ({type: 11, name: "thread", guild_id: GUILD, parent_id: parent});

it("checks embeds and attachments independently without blocking regular chat", async ({open}) => {
	const permissions = ViewChannel | SendMessages | PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.AttachFiles;
	const deny = (flag: bigint) => textChannel({
		permission_overwrites: [overwrite(GUILD, OverwriteType.Role, {deny: flag})],
	});
	const inspector = open({
		[A]: deny(PermissionFlagsBits.AttachFiles), [B]: deny(PermissionFlagsBits.EmbedLinks),
	}, permissions);
	expect(await inspector.inspect(A)).toMatchObject({canEmbed: true, canAttach: false, problems: []});
	expect(await inspector.inspect(B)).toMatchObject({canEmbed: false, canAttach: true, problems: []});
});

describe("usableChannels", () => {
	const member = {userId: BOT, roleIds: []};
	const hidden = [overwrite(GUILD, OverwriteType.Role, {deny: ViewChannel})];
	const silent = [overwrite(GUILD, OverwriteType.Role, {deny: SendMessages})];
	const listed: ListedChannel[] = [
		{id: "c2", type: 4, name: "Games", position: 2},
		{id: "c1", type: 4, name: "Info", position: 1},
		{id: "7", type: 2, name: "Voice", position: 0, parent_id: "c2"},
		{id: "8", type: 13, name: "Stage", position: 1, parent_id: "c2"},
		{id: "6", type: 0, name: "factorio", position: 5, parent_id: "c2"},
		{id: "5", type: 0, name: "secret", position: 4, parent_id: "c2", permission_overwrites: hidden},
		{id: "4", type: 5, name: "news", position: 3, parent_id: "c1"},
		{id: "3", type: 0, name: "rules", position: 2, parent_id: "c1", permission_overwrites: silent},
		{id: "2", type: 15, name: "forum", position: 1},
		{id: "1", type: 0, name: "lobby", position: 9},
	];

	it("lists the message channels the bot can read and send in, in Discord's order", () => {
		expect(usableChannels(listed, guild(ViewChannel | SendMessages), member)).toEqual([
			{id: "1", name: "lobby", kind: "text", category: null},
			{id: "4", name: "news", kind: "announcement", category: "Info"},
			{id: "6", name: "factorio", kind: "text", category: "Games"},
			{id: "7", name: "Voice", kind: "voice", category: "Games"},
			{id: "8", name: "Stage", kind: "stage", category: "Games"},
		]);
	});

	it("lists nothing in a server where the bot may not send", () => {
		expect(usableChannels(listed, guild(ViewChannel), member)).toEqual([]);
	});

	it("lists active writable threads by parent, including forum posts, without exposing hidden threads", async (
		{discord, open},
	) => {
		const inspector = open({}, ViewChannel | SendMessagesInThreads);
		const item = {id: "t", type: 11, name: "Build", parent_id: "2", guild_id: GUILD};
		discord.answer("GET", Routes.guildChannels(GUILD), listed);
		discord.answer("GET", Routes.guildActiveThreads(GUILD), {threads: [
			item, {...item, id: "u", parent_id: "5"}, {...item, id: "v", thread_metadata: {archived: true}},
			{...item, id: "w", type: 12}, {...item, id: "x", guild_id: "different"},
		]});
		expect(await inspector.usableChannels(GUILD)).toEqual([
			{id: "t", kind: "thread", name: "Build", category: "Threads in #forum"},
		]);
	});

	it("is read by the inspector from the server's channel list", async ({discord, open}) => {
		const inspector = open({});
		discord.answer("GET", Routes.guildChannels(GUILD), listed);
		// The ordinary channels are listed also when Discord does not list the threads.
		discord.answer("GET", Routes.guildActiveThreads(GUILD), refusal(403, 50001, "Missing Access"));

		const channels = await inspector.usableChannels(GUILD);
		expect(channels.map(channel => channel.name)).toEqual(["lobby", "news", "factorio", "Voice", "Stage"]);
	});
});

describe("listServers", () => {
	it("lists the bot's servers by name, with their icons", async ({discord, rest}) => {
		discord.answer("GET", Routes.userGuilds(), [{id: "2", name: "Zeta", icon: "abc"}, {id: "1", name: "Alpha"}]);

		expect(await listServers(rest)).toEqual([
			{id: "1", name: "Alpha", icon: null},
			{id: "2", name: "Zeta", icon: "abc"},
		]);
	});

	it("asks for the next page after the last server of a full one", async ({discord, rest}) => {
		const full = Array.from({length: 200}, (_, index) => ({id: String(index + 1), name: `S${index + 1}`}));
		discord.answerOnce("GET", Routes.userGuilds(), full);
		discord.answerOnce("GET", Routes.userGuilds(), [{id: "900", name: "Last"}]);

		expect(await listServers(rest)).toHaveLength(201);
		expect(discord.requests.map(({route, query}) => `${route}?${query}`)).toEqual([
			"/users/@me/guilds?limit=200", "/users/@me/guilds?limit=200&after=200",
		]);
	});
});

describe("describeAccess", () => {
	it("says who uses a channel that works", () => {
		expect(describeAccess(A, {label: "#chat in Guild", problems: []}, ["One", "Two"])).toEqual({
			level: "verbose",
			text: `Discord channel #chat in Guild (${A}): the bot can read and send. Used by One, Two.`,
		});
	});

	it("warns with the reason and who is affected", () => {
		expect(describeAccess(A, {label: A, problems: ["it does not exist"]}, ["One"])).toEqual({
			level: "warn",
			text: `Discord channel ${A} cannot be used: it does not exist.` +
				" Nothing is relayed for One until that is fixed.",
		});
	});
});

describe("channelFailure", () => {
	it("explains the answers that mean the channel is the problem, and no others", () => {
		expect(channelFailure({code: 10003})).toBe("it does not exist");
		expect(channelFailure({code: 50013})).toBe("the bot is not allowed to send messages in it");
		expect(channelFailure({code: 50035})).toBeNull();
		expect(channelFailure(new Error("x"))).toBeNull();
	});
});

describe("hasMessageContentIntent", () => {
	it("reads the intent from the application flags", async ({discord, rest}) => {
		for (const [flag, granted] of [[18, true], [19, true], [15, false]] as const) {
			discord.addBot(1 << flag);
			expect(await hasMessageContentIntent(rest)).toBe(granted);
		}
	});

	it("is null when Discord does not say", async ({discord, rest}) => {
		for (const answer of [{}, new Error("x")]) {
			discord.answer("GET", "/applications/@me", answer);
			expect(await hasMessageContentIntent(rest)).toBeNull();
		}
	});
});

describe("checkChannel", () => {
	it("names a channel the bot can read and send in", async ({open}) => {
		expect(await checkChannel(` ${A} `, {inspector: open({[A]: textChannel()})})).toEqual(
			{verdict: "ok", brief: null, label: "#chat in Guild", problems: [], place: PLACE},
		);
	});

	it.for([[2, "voice"], [5, "announcement"], [13, "stage"]])(
		"keeps channel type %i when looking up a pasted ID", async ([type, kind], {open}) => {
			const result = await checkChannel(A, {inspector: open({[A]: textChannel({type})})});
			expect(result.place?.kind).toBe(kind);
		},
	);

	it("uses the overwrites of the parent channel for a thread", async ({open}) => {
		const parent = textChannel({
			permission_overwrites: [overwrite(GUILD, OverwriteType.Role, {allow: SendMessagesInThreads})],
		});

		expect((await checkChannel(A, {inspector: open({[A]: thread(B), [B]: parent})})).verdict).toBe("ok");
	});

	it.for([
		["does not exist", {}, undefined, null, "doesn't exist", "it does not exist"],
		[
			"the bot is not in the server of", {[A]: refusal(403, 50001, "Missing Access")}, undefined, null,
			"no access", "the bot cannot see it: it is not in that server, or lacks View Channel there",
		],
		[
			"the bot may not view", {[A]: textChannel()}, SendMessages, "#chat in Guild", "no access",
			"the bot lacks View Channel there, so it can neither read nor send",
		],
		[
			"the bot may not send in", {[A]: textChannel()}, ViewChannel, "#chat in Guild", "can't send",
			"the bot lacks Send Messages there, so chat from the game cannot be posted",
		],
		[
			"is a thread the bot may not send in", {[A]: thread(B), [B]: textChannel()}, undefined, "#thread in Guild",
			"can't send", "the bot lacks Send Messages in Threads there, so chat from the game cannot be posted",
		],
		[
			"is a direct message", {[A]: {type: 1}}, undefined, null, "not in a server",
			"it is a direct message, not a channel in a server",
		],
		[
			"holds no messages", {[A]: {type: 4, name: "category", guild_id: GUILD}}, undefined, "#category in Guild",
			"not a text channel", "it is not a kind of channel that holds messages",
		],
		[
			"Discord does not take as an ID", {[A]: refusal(400, 50035, "Discord said no")}, undefined, null, "invalid",
			"Discord does not know it as a channel (Discord said no)",
		],
	] as const)("refuses a channel that %s", async ([, channels, everyone, label, brief, problem], {open}) => {
		const check = await checkChannel(A, {inspector: open(channels, everyone)});

		expect(check).toMatchObject({verdict: "refused", brief, label, problems: [problem]});
	});

	it.for([
		["", "no channel ID is entered"],
		["off", '"off" relays nothing, so there is no channel to check'],
		["general", "the value is not a Discord channel ID"],
	])("refuses %j without asking Discord", async ([raw, problem], {discord, open}) => {
		expect(await checkChannel(raw, {inspector: open({})})).toEqual(
			{verdict: "refused", brief: "invalid", label: null, problems: [problem], place: null},
		);
		expect(discord.requests).toEqual([]);
	});

	it.for([
		["the bot is not connected", null, "the bot is not connected to Discord"],
		[
			"Discord does not answer", {[A]: new Error("fetch failed")},
			"Discord could not be asked about it (fetch failed)",
		],
	] as const)("leaves a channel unchecked, not refused, when %s", async ([, channels, problem], {open}) => {
		expect(await checkChannel(A, channels && {inspector: open(channels)})).toEqual(
			{verdict: "unchecked", brief: null, label: null, problems: [problem], place: null},
		);
	});
});
