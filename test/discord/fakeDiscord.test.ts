import {createRequire} from "node:module";
import {DiscordAPIError, RateLimitError, REST, Routes} from "discord.js";
import {getGlobalDispatcher, MockAgent, request} from "undici";
import {describe, expect} from "vitest";
import {DISCORD_JS} from "../../discord/bot.js";
import {discordTest, rateLimited, refusal} from "./fakeDiscord.js";

// The Discord that the other tests use. It must not be kinder than the real one.

const CHANNEL = "111111111111111111";
const POSTS = Routes.channelMessages(CHANNEL);

/** Discord takes every message. A test that expects a wrong request closes `discord` itself. */
const it = discordTest.extend("rest", ({discord}) => {
	discord.answer("POST", POSTS, {id: "1"});
	return DISCORD_JS.rest("token");
});

it("replaces the network of the undici that discord.js itself uses", async ({discord}) => {
	const ours = createRequire(import.meta.url);
	const ofDiscord = createRequire(createRequire(ours.resolve("discord.js")).resolve("@discordjs/rest"));
	// Node 26 fetch and discord.js use different dispatcher versions. Both must see the same guard.
	const client = ofDiscord("undici") as Pick<typeof import("undici"), "getGlobalDispatcher">;
	const fake = getGlobalDispatcher();
	expect(fake).toBeInstanceOf(MockAgent);
	expect(client.getGlobalDispatcher()).toBe(fake);
	await discord.close();
	expect(getGlobalDispatcher()).not.toBe(fake);
	expect(getGlobalDispatcher()).toBeInstanceOf(MockAgent);
	expect(client.getGlobalDispatcher()).toBe(getGlobalDispatcher());
});

describe("A planned request", () => {
	it("is sent and answered by the real discord.js, which also makes the errors", async ({discord, rest}) => {
		discord.answer("GET", Routes.user("@me"), {id: "42"});
		expect(await rest.get(Routes.user("@me"))).toEqual({id: "42"});
		expect(discord.requests).toEqual([
			{method: "GET", route: "/users/%40me", query: "", token: "token", body: undefined, files: []},
		]);

		discord.answerOnce("GET", Routes.channel(CHANNEL), refusal(403, 50001, "Missing Access"));
		const refused = rest.get(Routes.channel(CHANNEL));
		await expect(refused).rejects.toBeInstanceOf(DiscordAPIError);
		await expect(refused).rejects.toMatchObject({status: 403, code: 50001, message: "Missing Access"});
	});

	it("shows the JSON and the names of the files of an upload", async ({discord, rest}) => {
		const body = {content: "here", allowed_mentions: {parse: []}};
		await rest.post(POSTS, {body, files: [{name: "map.jpg", data: Buffer.from("image")}]});
		expect(discord.requests).toMatchObject([{body, files: ["map.jpg"]}]);
	});

	it("can meet a rate limit, for which discord.js waits a little longer than Discord asks", async ({discord}) => {
		discord.answer("POST", POSTS, rateLimited(5));
		const rest = new REST({version: "10", rejectOnRateLimit: () => true}).setToken("token");
		const limited = rest.post(POSTS, {body: {content: "hi"}});
		await expect(limited).rejects.toBeInstanceOf(RateLimitError);
		await expect(limited).rejects.toMatchObject({retryAfter: 5050, scope: "user"});
		// discord.js remembers the limit, so the next message does not even leave.
		await expect(rest.post(POSTS, {body: {content: "hi"}})).rejects.toBeInstanceOf(RateLimitError);
		expect(discord.requests).toHaveLength(1);
	});
});

describe("A request that Discord would not take fails the test, also when its error was caught", () => {
	const embeds = [{title: "Title"}];

	it.for([
		["a text over the documented limit", {content: "x".repeat(2001)}, "/content must NOT have more than 2000"],
		["a field that Discord ignores", {content: "hi", allowedMentions: {}},
			"it must NOT have additional properties"],
		["a wrong field inside an embed", {embeds: [{...embeds[0], colour: 1}]},
			"/embeds/0 must NOT have additional properties"],
		["a value of the wrong type", {embeds: "Title"}, "/embeds must be array"],
		["a null list of embeds without text", {embeds: null}, "/embeds must be array"],
		["an empty message with null embeds", {content: "", embeds: null}, "/embeds must be array"],
		["a null title alone", {embeds: [{title: null}]}, "/embeds/0/title must be string"],
		["only a color", {embeds: [{color: 42}]}, "required property 'title'"],
		["an empty author name", {embeds: [{author: {name: ""}}]}, "/embeds/0/author/name"],
		["a null thumbnail URL", {embeds: [{thumbnail: {url: null}}]}, "/embeds/0/thumbnail/url"],
		["an empty embed", {embeds: [{}]}, "required property 'title'"],
		["an author without a name", {embeds: [{author: {}}]}, "required property 'name'"],
		["a thumbnail without an image", {embeds: [{thumbnail: {}}]}, "required property 'url'"],
		["an image without a URL", {embeds: [{image: {}}]}, "required property 'url'"],
		["an empty image URL", {embeds: [{image: {url: ""}}]}, "/embeds/0/image/url"],
		["a message with nothing in it", {content: ""}, "/content must NOT have fewer than 1"],
		["a mention of a kind that does not exist", {content: "hi", allowed_mentions: {parse: ["all"]}}, "/parse/0"],
	])("%s", async ([, body, problem], {discord, rest}) => {
		await expect(rest.post(POSTS, {body})).rejects.toMatchObject({status: 400, code: 50035});
		await expect(discord.close()).rejects.toThrow(problem);
	});

	it.fails("without closing it in the test", async ({rest}) => {
		await rest.post(POSTS, {body: {content: ""}}).catch(() => {});
	});

	it("an integer for the default permissions on a command", async ({discord, rest}) => {
		const route = Routes.applicationGuildCommands("42", CHANNEL);
		discord.answer("POST", route, {id: "7"});
		const body = {name: "online", description: "Who is online", default_member_permissions: 0};
		await expect(rest.post(route, {body})).rejects.toMatchObject({status: 400, code: 50035});
		await expect(discord.close()).rejects.toThrow("/default_member_permissions");
	});

	it("an upload with a wrong body", async ({discord, rest}) => {
		const files = [{name: "map.jpg", data: Buffer.from("image")}];
		await expect(rest.post(POSTS, {body: {content: "x".repeat(2001)}, files})).rejects.toThrow("Invalid Form Body");
		await expect(discord.close()).rejects.toThrow("/content");
	});

	it.for([
		["one that no answer is planned for", Routes.channel(CHANNEL), "plans no answer"],
		["one that does not exist", "/channels/1/message", "no such request"],
		["one for something that cannot be an ID", Routes.channel("general"), "/channel_id must match pattern"],
	] as const)("%s", async ([, route, problem], {discord, rest}) => {
		await expect(rest.get(route)).rejects.toThrow("Not planned");
		await expect(discord.close()).rejects.toThrow(problem);
	});

	it.for([
		["limit=201", "/limit must be <= 200"], ["page=2", "must NOT have additional properties"],
		["limit=1&limit=2", "same parameter twice"],
	])("a list that is asked for with %s", async ([query, problem], {discord, rest}) => {
		discord.answer("GET", Routes.userGuilds(), []);
		await expect(rest.get(Routes.userGuilds(), {query: new URLSearchParams(query)}))
			.rejects.toThrow("Invalid Form Body");
		await expect(discord.close()).rejects.toThrow(problem);
	});

	it("a query that has the name of an ID in the path", async ({discord, rest}) => {
		const query = new URLSearchParams({channel_id: CHANNEL});
		await expect(rest.get(Routes.channel("general"), {query})).rejects.toThrow("Not planned");
		await expect(discord.close()).rejects.toThrow(/\/channel_id must match pattern[^]*The query is wrong/);
	});

	it("a body where Discord reads none", async ({discord}) => {
		const rest = new REST({version: "10"}).setToken("token");
		discord.answer("DELETE", Routes.guildEmoji(CHANNEL, CHANNEL), {});
		await expect(rest.delete(Routes.guildEmoji(CHANNEL, CHANNEL), {body: {name: "iron"}}))
			.rejects.toThrow("Invalid Form Body");
		await expect(discord.close()).rejects.toThrow("This request has no body");
	});

	it.for([
		["an unknown address", "http://127.0.0.1:65000/path?invite=private-marker", undefined],
		["an unknown query", "https://discord.com/api/v10/channels/1?private-marker", undefined],
		["an unknown repeated key", "https://discord.com/api/v10/channels/1?private-marker&private-marker", undefined],
		["unknown fields", "https://discord.com/api/v10/channels/1/messages", '{"content":"hi","private-marker":1}'],
		["a localization key", "https://discord.com/api/v10/applications/1/guilds/2/commands",
			'{"name":"test","name_localizations":{"private-marker":7}}'],
		["a description locale", "https://discord.com/api/v10/applications/1/guilds/2/commands",
			'{"name":"test","description_localizations":{"private-marker":7}}'],
		["an invite", "https://discord.com/api/v10/invites/private-marker", undefined],
		["a malformed body", "https://discord.com/api/v10/channels/1/messages", "private-marker"],
	] as const)("keeps %s out of network failures", async ([, url, body], {discord}) => {
		const failure = await request(url, {method: body ? "POST" : "GET", body}).catch((err: Error) => err);
		expect(failure).toBeInstanceOf(Error);
		const problem = await discord.close().catch((err: Error) => err);
		expect(problem).toBeInstanceOf(Error);
		expect([failure, problem].join(" ")).not.toContain("private-marker");
	});

	it("one whose answer is broken", async ({discord, rest}) => {
		discord.answer("GET", Routes.channel(CHANNEL), () => { throw new Error("a mistake in the test"); });
		await expect(rest.get(Routes.channel(CHANNEL))).rejects.toThrow("The answer failed");
		await expect(discord.close()).rejects.toThrow("a mistake in the test");
	});

	it("an emoji whose picture is not image data", async ({discord, rest}) => {
		const route = Routes.guildEmojis(CHANNEL);
		discord.answer("POST", route, {});
		await expect(rest.post(route, {body: {name: "iron", image: "YWJj"}})).rejects.toThrow("Invalid Form Body");
		await expect(discord.close()).rejects.toThrow("/image must match pattern");
	});
});

describe("A picture of an emoji", () => {
	it.for(["", "%%%", "abc", "Ym==Xw==", "abcd=="])("rejects malformed Base64 %j", async (data, {discord, rest}) => {
		const route = Routes.guildEmojis(CHANNEL);
		discord.answer("POST", route, {});
		const image = `data:image/png;base64,${data}`;
		await expect(rest.post(route, {body: {name: "iron", image}})).rejects.toThrow("Invalid Form Body");
		await expect(discord.close()).rejects.toThrow("/image must match pattern");
	});

	it.for(["jpeg", "png", "gif", "webp", "avif"])("can be %s", async (type, {discord, rest}) => {
		const route = Routes.guildEmojis(CHANNEL);
		discord.answer("POST", route, {id: "1"});
		const image = `data:image/${type};base64,YWJj`;
		expect(await rest.post(route, {body: {name: "iron", image}})).toEqual({id: "1"});
	});
});
