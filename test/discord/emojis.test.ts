import {Check as matches} from "@sinclair/typebox/value";
import {PermissionFlagsBits} from "discord.js";
import {describe, expect, vi} from "vitest";
import {applicationEmojis, EmojiRateLimit} from "../../discord/emojis.js";
import {checkedUser} from "../fakes.js";
import {IconDoctorRequest} from "../../lib/iconReport.js";
import {
	ApplyIconSyncRequest, IconJobRequest, PlanIconSyncRequest, MANAGE_ICONS_PERMISSION, plugin,
} from "../../index.js";
import {discordTest, rateLimited, refusal, Reply} from "./fakeDiscord.js";

const id = "123456789012345678";
const emoji = {id: "765432109876543210", name: "cr_test"};
/** discord.js waits 50 ms longer than Discord asks for. */
const LIMITED = {retryAfterMs: 5050, message: "Discord emoji rate limit"};

const it = discordTest.extend("session", () => applicationEmojis(id, "fake"));

describe("Discord server emojis", () => {
	const guild = "345678901234567890";
	const base = `/guilds/${guild}`;
	const role = "345678901234567891";
	const subscriber = "345678901234567892";
	const {CreateGuildExpressions, ManageGuildExpressions, Administrator} = PermissionFlagsBits;
	const onServer = it
		.extend("info", ({discord}) => {
			const info = {
				id: guild, name: "Solar", premium_tier: 0, features: [] as string[],
				roles: [
					{id: guild, permissions: "0"},
					{id: role, permissions: String(CreateGuildExpressions)},
					{id: subscriber, permissions: "0", tags: {subscription_listing_id: "123"}},
				],
			};
			discord.answer("GET", base, () => info);
			discord.answer("GET", `${base}/members/${id}`, {roles: [role], user: {id}});
			return info;
		})
		/** Gives the bot's role this permission instead. */
		.extend("allow", ({info}) => (permission: bigint) => { info.roles[1].permissions = String(permission); })
		.extend("listed", ({discord}) => (emojis: object[]) => discord.answer("GET", `${base}/emojis`, emojis))
		.extend("server", ({discord, session, info, listed}) => {
			listed([]);
			discord.answer("POST", `${base}/emojis`, {...emoji, roles: [], available: true, user: {id}});
			return session.server!;
		});

	onServer("reserves all names and counts only regular static slots without exposing users or roles", async (
		{server, discord, listed},
	) => {
		const reserved = [
			{id: "765432109876543211", name: "Nauvis", animated: true},
			{id: "765432109876543212", name: "managed", managed: true},
			{id: "765432109876543213", name: "customer", roles: [subscriber]},
			{id: "765432109876543214", name: "private", roles: [role]},
			{id: "765432109876543215", name: "unavailable", available: false},
		];
		listed([{...emoji, user: {id}, roles: []}, ...reserved]);
		expect(await server.inventory(guild)).toEqual({
			id: guild, name: "Solar", applicationId: id, capacity: 50, used: 3, canCreate: true,
			canRename: false,
			emojis: [{...emoji, canRename: true}, ...reserved.map(e => ({
				id: e.id, name: e.name, usable: false, canRename: false,
			}))],
		});
		expect(discord.routes("GET")).toHaveLength(3);
		expect(discord.routes("POST")).toEqual([]);
	});

	onServer.for([[1, 100], [2, 150], [3, 250]])("counts static slots for tier %d and MORE_EMOJI", async (
		[tier, slots], {info, server},
	) => {
		info.premium_tier = tier;
		expect((await server.inventory(guild)).capacity).toBe(slots);
		info.features.push("MORE_EMOJI");
		expect((await server.inventory(guild)).capacity).toBe(Math.max(200, slots));
	});

	onServer("checks Create Expressions on the bot's roles, including Administrator", async (
		{server, discord, allow},
	) => {
		allow(Administrator);
		expect((await server.inventory(guild)).canCreate).toBe(true);
		allow(ManageGuildExpressions);
		expect((await server.inventory(guild)).canCreate).toBe(false);
		allow(CreateGuildExpressions);
		discord.answer("GET", `${base}/members/${id}`, {roles: []});
		expect((await server.inventory(guild)).canCreate).toBe(false);
	});

	onServer.for([
		[0n, false, false],
		[CreateGuildExpressions, true, false],
		[ManageGuildExpressions, true, true],
		[Administrator, true, true],
	] as const)("checks ownership and role permissions for renames with %s", async (
		[permission, own, others], {server, listed, allow},
	) => {
		allow(permission);
		listed([
			{...emoji, user: {id}},
			{...emoji, id: "765432109876543211", user: {id: role}, roles: [role]},
			{...emoji, id: "765432109876543212", animated: true},
			{...emoji, id: "765432109876543213", user: {id}, managed: true},
			{...emoji, id: "765432109876543214", user: {id}, available: false},
		]);
		const inventory = await server.inventory(guild);
		expect(inventory.canRename).toBe(others);
		expect(inventory.emojis.map(e => e.canRename)).toEqual([own, others, others, false, false]);
		expect(inventory.emojis.filter(e => e.separateQuota).map(e => e.id))
			.toEqual(others ? ["765432109876543212"] : []);
	});

	onServer("rejects invalid IDs before I/O and creates public emojis only on the selected server", async (
		{server, discord},
	) => {
		const png = Buffer.from("abc");
		await expect(server.inventory("../")).rejects.toThrow("Invalid");
		await expect(server.create("../", emoji.name, png)).rejects.toThrow("Invalid");
		expect(discord.requests).toEqual([]);
		expect(await server.create(guild, emoji.name, png)).toEqual(emoji);
		expect(discord.requests).toEqual([expect.objectContaining({
			method: "POST", route: `${base}/emojis`,
			body: {name: emoji.name, roles: [], image: "data:image/png;base64,YWJj"},
		})]);
	});

	onServer("rejects mismatched or malformed server data and redacts inventory errors", async (
		{server, discord, listed, info},
	) => {
		discord.answerOnce("GET", base, new Error("sensitive error"));
		await expect(server.inventory(guild)).rejects.toThrow(/^Server emoji inventory unavailable$/);
		discord.answerOnce("GET", base, {...info, id});
		await expect(server.inventory(guild)).rejects.toThrow("Invalid");
		listed([{...emoji, id: null}]);
		await expect(server.inventory(guild)).rejects.toThrow("Invalid");
		listed([]);
		info.roles[0].permissions = "sensitive value";
		await expect(server.inventory(guild)).rejects.toThrow(/^Invalid server inventory$/);
		info.roles[0].permissions = "-1";
		await expect(server.inventory(guild)).rejects.toThrow(/^Invalid server inventory$/);
		expect(discord.routes("POST")).toEqual([]);
	});

	onServer.for(["GET", "POST"] as const)("reports only the retry delay without replaying %s", async (
		method, {server, discord},
	) => {
		discord.answer(method, method === "GET" ? base : `${base}/emojis`, rateLimited(5));
		const result = method === "GET" ? server.inventory(guild) : server.create(guild, emoji.name, Buffer.alloc(1));
		await expect(result).rejects.toBeInstanceOf(EmojiRateLimit);
		await expect(result).rejects.toMatchObject(LIMITED);
		expect(discord.routes(method)).toHaveLength(method === "GET" ? 3 : 1);
	});

	onServer("never retries a failed create or accepts a renamed, restricted or unusable response", async (
		{server, discord},
	) => {
		const create = () => server.create(guild, emoji.name, Buffer.alloc(1));
		const failure = /^Unconfirmed Discord emoji creation$/;
		discord.answerOnce("POST", `${base}/emojis`, refusal(500, 0, "sensitive request"));
		await expect(create()).rejects.toThrow(/^Unconfirmed Discord emoji creation \(HTTP 500\)$/);
		const invalid = [{name: "other"}, {roles: [role]}, {available: false}, {managed: true}, {animated: true}];
		for (const fields of invalid) {
			discord.answerOnce("POST", `${base}/emojis`, {...emoji, ...fields});
			await expect(create()).rejects.toThrow(failure);
		}
		expect(discord.routes("POST")).toHaveLength(invalid.length + 1);
	});
});

describe("Discord emoji edits", () => {
	const guild = "345678901234567890";
	const appEmoji = `/applications/${id}/emojis/${emoji.id}` as const;
	const guildEmoji = `/guilds/${guild}/emojis/${emoji.id}` as const;

	it.for(["app", "server"])("removes only the requested %s emoji with one bodyless DELETE", async (
		destination, {discord, session},
	) => {
		const app = destination === "app";
		const route = app ? appEmoji : guildEmoji;
		discord.answer("DELETE", route, new Reply(204));
		const result = app ? session.remove!(emoji.id) : session.server!.remove!(guild, emoji.id);
		await expect(result).resolves.toBeUndefined();
		expect(discord.requests).toEqual([expect.objectContaining({method: "DELETE", route, body: undefined})]);
	});

	it("rejects invalid scopes and emoji IDs before DELETE", async ({discord, session}) => {
		// @ts-expect-error A number, as untyped code can pass it.
		const refused: string[] = ["", "../", "1".repeat(16), "1".repeat(20), Number(id)];
		for (const invalid of refused) {
			const other = applicationEmojis(invalid, "fake");
			await expect(other.remove!(emoji.id)).rejects.toThrow("Invalid");
			await expect(session.remove!(invalid)).rejects.toThrow("Invalid");
			await expect(session.server!.remove!(invalid, emoji.id)).rejects.toThrow("Invalid");
			await expect(session.server!.remove!(guild, invalid)).rejects.toThrow("Invalid");
		}
		expect(discord.requests).toEqual([]);
	});

	it("redacts uncertain DELETE failures without retrying the request", async ({discord, session}) => {
		discord.answer("DELETE", guildEmoji, refusal(500, 0, "private request"));
		await expect(session.server!.remove!(guild, emoji.id)).rejects
			.toThrow(/^Unconfirmed Discord emoji removal \(HTTP 500\)$/);
		expect(discord.requests).toHaveLength(1);
	});

	it("preserves the retry delay without replaying a rate-limited DELETE", async ({discord, session}) => {
		discord.answer("DELETE", appEmoji, rateLimited(5));
		await expect(session.remove!(emoji.id)).rejects.toMatchObject(LIMITED);
		expect(discord.requests).toHaveLength(1);
	});

	it.for(["app", "server"])("patches only the name of the selected %s emoji", async (
		destination, {discord, session},
	) => {
		const name = destination === "app" ? "A1" : "a_B3".repeat(8);
		const app = destination === "app";
		const route = app ? appEmoji : guildEmoji;
		discord.answer("PATCH", route, {...emoji, name, user: {id}, roles: [guild]});
		const result = app ? await session.rename!(emoji.id, name)
			: await session.server!.rename!(guild, emoji.id, name);
		expect(result).toEqual({id: emoji.id, name});
		expect(discord.requests).toEqual([expect.objectContaining({method: "PATCH", route, body: {name}})]);
	});

	it("rejects invalid names, destination and emoji IDs before PATCH", async ({discord, session}) => {
		for (const name of ["", "x", "a".repeat(33), "two words", "bad-name", "ab\n", "😄"]) {
			await expect(session.rename!(emoji.id, name)).rejects.toThrow("Invalid");
			await expect(session.server!.rename!(guild, emoji.id, name)).rejects.toThrow("Invalid");
		}
		await expect(session.rename!("../", emoji.name)).rejects.toThrow("Invalid");
		await expect(session.server!.rename!("../", emoji.id, emoji.name)).rejects.toThrow("Invalid");
		await expect(session.server!.rename!(guild, "../", emoji.name)).rejects.toThrow("Invalid");
		expect(discord.requests).toEqual([]);
	});

	it("never replays uncertain renames or trusts a mismatched response", async ({discord, session}) => {
		const rename = () => session.server!.rename!(guild, emoji.id, emoji.name);
		for (const answer of [refusal(500, 0, "private"), {...emoji, id}, {...emoji, name: "unexpected"}]) {
			discord.answerOnce("PATCH", guildEmoji, answer);
		}
		await expect(rename()).rejects.toThrow(/^Unconfirmed Discord emoji rename \(HTTP 500\)$/);
		for (let i = 0; i < 2; i++) {
			await expect(rename()).rejects.toThrow(/^Unconfirmed Discord emoji rename$/);
		}
		expect(discord.requests).toHaveLength(3);
	});

	it("returns only a sanitized retry delay on PATCH rate limits", async ({discord, session}) => {
		discord.answer("PATCH", appEmoji, rateLimited(5));
		await expect(session.rename!(emoji.id, emoji.name)).rejects.toMatchObject(LIMITED);
		expect(discord.requests).toHaveLength(1);
	});

	it("keeps managed and unavailable app emojis read-only and animated art out of static bindings", async (
		{discord, session},
	) => {
		discord.answer("GET", `/applications/${id}/emojis`, {items: [
			{...emoji, managed: true}, {...emoji, available: false}, {...emoji, animated: true},
		]});
		expect(await session.list()).toEqual([
			{...emoji, usable: false, canRename: false}, {...emoji, usable: false, canRename: false},
			{...emoji, usable: false},
		]);
	});
});

describe("Discord application icons", () => {
	const route = `/applications/${id}/emojis`;

	it("lists and creates application emojis without exposing uploader details", async ({discord, session}) => {
		const entry = {...emoji, user: {id}};
		discord.answer("GET", route, {items: [entry]});
		discord.answer("POST", route, entry);
		expect(await session.list()).toEqual([emoji]);
		expect(discord.routes("GET")).toEqual([route]);
		const png = Buffer.from("image");
		expect(await session.create(emoji.name, png)).toEqual(emoji);
		expect(discord.routes("POST")).toEqual([route]);
		expect(discord.requests.at(-1)!.body).toEqual({
			name: emoji.name, image: `data:image/png;base64,${png.toString("base64")}`,
		});
	});

	it("distinguishes an app inventory rate limit from an unconfirmed failure", async ({discord, session}) => {
		discord.answerOnce("GET", route, refusal(500, 0, "sensitive request"));
		discord.answerOnce("GET", route, rateLimited(5));
		await expect(session.list()).rejects.toThrow("Discord emoji inventory unavailable");
		const limited = session.list();
		await expect(limited).rejects.toBeInstanceOf(EmojiRateLimit);
		await expect(limited).rejects.toMatchObject(LIMITED);
		expect(discord.requests).toMatchObject([{method: "GET"}, {method: "GET"}]);
	});

	it("never treats malformed inventory as empty or repeats a failed POST", async ({discord, session}) => {
		discord.answer("GET", route, {items: [{...emoji, id: "invalid"}]});
		discord.answer("POST", route, refusal(500, 0, "sensitive request"));
		await expect(session.list()).rejects.toThrow("Invalid");
		await expect(session.create(emoji.name, Buffer.alloc(1))).rejects.toThrow("Unconfirmed Discord emoji creation");
		expect(discord.routes("POST")).toEqual([route]);
	});

	it("allows only prototype selections for review and a review ID for apply", () => {
		const item = {category: "item", id: "iron-plate"} as const;
		const plan = new PlanIconSyncRequest(1, [item]);
		expect(matches(PlanIconSyncRequest.jsonSchema, plan)).toBe(true);
		expect(matches(PlanIconSyncRequest.jsonSchema, {...plan, selection: [{...item, url: "file"}]})).toBe(false);
		const apply = new ApplyIconSyncRequest("12345678-1234-1234-1234-123456789012");
		expect(matches(ApplyIconSyncRequest.jsonSchema, apply)).toBe(true);
		expect(matches(ApplyIconSyncRequest.jsonSchema, {...apply, selection: [item]})).toBe(false);
	});

	it("allows inspection with config read and channel check access only", () => {
		const checkPermission = vi.fn();
		IconDoctorRequest.permission(checkedUser({checkPermission}));
		expect(plugin.messages).toContain(IconDoctorRequest);
		expect(checkPermission.mock.calls).toEqual([
			["core.controller.get_config"], ["core.instance.get_config"], ["chat_relay.channel.check"],
		]);
		expect(matches(IconDoctorRequest.jsonSchema, {instanceId: 1, token: "ignored"})).toBe(false);
	});

	it("gates all management requests on controller editing and opt-in icon access", () => {
		expect(plugin.permissions).toContainEqual(expect.objectContaining({
			name: MANAGE_ICONS_PERMISSION, grantByDefault: false,
		}));
		for (const request of [PlanIconSyncRequest, ApplyIconSyncRequest, IconJobRequest]) {
			expect(plugin.messages).toContain(request);
			expect(request.src).toBe("control");
			const checkPermission = vi.fn();
			request.permission(checkedUser({checkPermission}));
			expect(checkPermission.mock.calls).toEqual([["core.controller.update_config"], [MANAGE_ICONS_PERMISSION]]);
		}
	});
});
