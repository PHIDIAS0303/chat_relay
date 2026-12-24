import {Check as matches} from "@sinclair/typebox/value";
import {PermissionFlagsBits, RateLimitError} from "discord.js";
import {describe, expect, it, vi} from "vitest";
import {applicationEmojis, EmojiRateLimit} from "../../discord/emojis.js";
import {checkedUser} from "../fakes.js";
import {IconDoctorRequest} from "../../lib/iconReport.js";
import {
	ApplyIconSyncRequest, IconJobRequest, PlanIconSyncRequest, MANAGE_ICONS_PERMISSION, plugin,
} from "../../index.js";

const id = "123456789012345678";
const emoji = {id: "765432109876543210", name: "cr_test"};

describe("Discord server emojis", () => {
	const guild = "345678901234567890";
	const base = `/guilds/${guild}`;
	const role = "345678901234567891";
	const subscriber = "345678901234567892";
	const {CreateGuildExpressions, ManageGuildExpressions, Administrator} = PermissionFlagsBits;
	function setup(permission = CreateGuildExpressions) {
		const info = {
			id: guild, name: "Solar", premium_tier: 0, features: [] as string[],
			roles: [
				{id: guild, permissions: "0"},
				{id: role, permissions: String(permission)},
				{id: subscriber, permissions: "0", tags: {subscription_listing_id: "123"}},
			],
		};
		const responses: Record<string, unknown> = {
			[base]: info,
			[`${base}/members/${id}`]: {roles: [role], user: {id}},
			[`${base}/emojis`]: [],
		};
		const client = {
			get: vi.fn(async (path: string) => responses[path]),
			post: vi.fn(async (): Promise<unknown> => ({...emoji, roles: [], available: true, user: {id}})),
		};
		return {info, responses, client, server: applicationEmojis(id, "fake", client).server!};
	}

	it("reserves all names and counts only regular static slots without exposing users or roles", async () => {
		const {server, client, responses} = setup();
		const reserved = [
			{id: "765432109876543211", name: "Nauvis", animated: true},
			{id: "765432109876543212", name: "managed", managed: true},
			{id: "765432109876543213", name: "customer", roles: [subscriber]},
			{id: "765432109876543214", name: "private", roles: [role]},
			{id: "765432109876543215", name: "unavailable", available: false},
		];
		responses[`${base}/emojis`] = [{...emoji, user: {id}, roles: []}, ...reserved];
		expect(await server.inventory(guild)).toEqual({
			id: guild, name: "Solar", applicationId: id, capacity: 50, used: 3, canCreate: true,
			canRename: false,
			emojis: [{...emoji, canRename: true}, ...reserved.map(e => ({
				id: e.id, name: e.name, usable: false, canRename: false,
			}))],
		});
		expect(client.get).toHaveBeenCalledTimes(3);
		expect(client.post).not.toHaveBeenCalled();
	});

	it.each([[1, 100], [2, 150], [3, 250]])("counts static slots for tier %d and MORE_EMOJI", async (tier, slots) => {
		const {info, server} = setup();
		info.premium_tier = tier;
		expect((await server.inventory(guild)).capacity).toBe(slots);
		info.features.push("MORE_EMOJI");
		expect((await server.inventory(guild)).capacity).toBe(Math.max(200, slots));
	});

	it("checks Create Expressions on the bot's roles, including Administrator", async () => {
		expect((await setup(Administrator).server.inventory(guild)).canCreate).toBe(true);
		expect((await setup(ManageGuildExpressions).server.inventory(guild)).canCreate).toBe(false);
		const {server, responses} = setup();
		responses[`${base}/members/${id}`] = {roles: []};
		expect((await server.inventory(guild)).canCreate).toBe(false);
	});

	it.each([
		[0n, false, false],
		[CreateGuildExpressions, true, false],
		[ManageGuildExpressions, true, true],
		[Administrator, true, true],
	] as const)("checks ownership and role permissions for renames with %s", async (permission, own, others) => {
		const {server, responses} = setup(permission);
		responses[`${base}/emojis`] = [
			{...emoji, user: {id}},
			{...emoji, id: "765432109876543211", user: {id: role}, roles: [role]},
			{...emoji, id: "765432109876543212", animated: true},
			{...emoji, id: "765432109876543213", user: {id}, managed: true},
			{...emoji, id: "765432109876543214", user: {id}, available: false},
		];
		const inventory = await server.inventory(guild);
		expect(inventory.canRename).toBe(others);
		expect(inventory.emojis.map(e => e.canRename)).toEqual([own, others, others, false, false]);
		expect(inventory.emojis.filter(e => e.separateQuota).map(e => e.id))
			.toEqual(others ? ["765432109876543212"] : []);
	});

	it("rejects invalid IDs before I/O and creates public emojis only on the selected server", async () => {
		const {server, client} = setup();
		const png = Buffer.from("abc");
		await expect(server.inventory("../")).rejects.toThrow("Invalid");
		await expect(server.create("../", emoji.name, png)).rejects.toThrow("Invalid");
		expect(client.get).not.toHaveBeenCalled();
		expect(await server.create(guild, emoji.name, png)).toEqual(emoji);
		expect(client.post).toHaveBeenCalledExactlyOnceWith(`${base}/emojis`, {
			body: {name: emoji.name, roles: [], image: "data:image/png;base64,YWJj"},
		});
	});

	it("rejects mismatched or malformed server data and redacts inventory errors", async () => {
		const {server, client, responses, info} = setup();
		client.get.mockRejectedValueOnce(new Error("sensitive error"));
		await expect(server.inventory(guild)).rejects.toThrow(/^Server emoji inventory unavailable$/);
		responses[base] = {...info, id};
		await expect(server.inventory(guild)).rejects.toThrow("Invalid");
		responses[base] = info;
		responses[`${base}/emojis`] = [{...emoji, id: null}];
		await expect(server.inventory(guild)).rejects.toThrow("Invalid");
		responses[`${base}/emojis`] = [];
		info.roles[0].permissions = "sensitive value";
		await expect(server.inventory(guild)).rejects.toThrow(/^Invalid server inventory$/);
		info.roles[0].permissions = "-1";
		await expect(server.inventory(guild)).rejects.toThrow(/^Invalid server inventory$/);
		expect(client.post).not.toHaveBeenCalled();
	});

	it.each(["GET", "POST"] as const)("reports only the retry delay without replaying %s", async method => {
		const {server, client} = setup();
		const request = method === "GET" ? client.get : client.post;
		request.mockRejectedValueOnce(new RateLimitError({
			method, hash: "private", route: base, majorParameter: guild, scope: "shared", timeToReset: 5000,
			limit: 1, global: false, retryAfter: 5000, sublimitTimeout: 0, url: "private",
		}));
		const result = method === "GET" ? server.inventory(guild) : server.create(guild, emoji.name, Buffer.alloc(1));
		await expect(result).rejects.toBeInstanceOf(EmojiRateLimit);
		await expect(result).rejects.toMatchObject({retryAfterMs: 5000, message: "Discord emoji rate limit"});
		expect(request).toHaveBeenCalledTimes(method === "GET" ? 3 : 1);
	});

	it("never retries a failed create or accepts a renamed, restricted or unusable response", async () => {
		const {server, client} = setup();
		const create = () => server.create(guild, emoji.name, Buffer.alloc(1));
		const failure = /^Unconfirmed Discord emoji creation$/;
		client.post.mockRejectedValueOnce(new Error("sensitive request"));
		await expect(create()).rejects.toThrow(failure);
		const invalid = [{name: "other"}, {roles: [role]}, {available: false}, {managed: true}, {animated: true}];
		for (const fields of invalid) {
			client.post.mockResolvedValueOnce({...emoji, ...fields});
			await expect(create()).rejects.toThrow(failure);
		}
		expect(client.post).toHaveBeenCalledTimes(invalid.length + 1);
	});
});

describe("Discord emoji edits", () => {
	const guild = "345678901234567890";
	function setup() {
		const client = {get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn()};
		const session = applicationEmojis(id, "fake", client);
		return {client, session};
	}

	it.each(["app", "server"])("removes only the requested %s emoji with one bodyless DELETE", async destination => {
		const {client, session} = setup();
		client.delete.mockResolvedValueOnce(new ArrayBuffer(0));
		const app = destination === "app";
		const result = app ? session.remove!(emoji.id) : session.server!.remove!(guild, emoji.id);
		await expect(result).resolves.toBeUndefined();
		const scope = app ? `/applications/${id}` : `/guilds/${guild}`;
		expect(client.delete).toHaveBeenCalledExactlyOnceWith(`${scope}/emojis/${emoji.id}`);
		expect(client.patch).not.toHaveBeenCalled();
		expect(client.post).not.toHaveBeenCalled();
	});

	it("rejects invalid scopes and emoji IDs before DELETE", async () => {
		const {client, session} = setup();
		// @ts-expect-error A number, as untyped code can pass it.
		const refused: string[] = ["", "../", "1".repeat(16), "1".repeat(20), Number(id)];
		for (const invalid of refused) {
			const other = applicationEmojis(invalid, "fake", client);
			await expect(other.remove!(emoji.id)).rejects.toThrow("Invalid");
			await expect(session.remove!(invalid)).rejects.toThrow("Invalid");
			await expect(session.server!.remove!(invalid, emoji.id)).rejects.toThrow("Invalid");
			await expect(session.server!.remove!(guild, invalid)).rejects.toThrow("Invalid");
		}
		expect(client.delete).not.toHaveBeenCalled();
	});

	it("redacts uncertain DELETE failures without retrying the request", async () => {
		const {client, session} = setup();
		client.delete.mockRejectedValueOnce(new Error("private request"));
		await expect(session.server!.remove!(guild, emoji.id)).rejects.toThrow(/^Unconfirmed Discord emoji removal$/);
		expect(client.delete).toHaveBeenCalledOnce();
	});

	it("preserves the retry delay without replaying a rate-limited DELETE", async () => {
		const {client, session} = setup();
		client.delete.mockRejectedValueOnce(new RateLimitError({
			method: "DELETE", hash: "private", route: "/applications", majorParameter: id,
			scope: "shared", timeToReset: 250, limit: 1, global: false, retryAfter: 250,
			sublimitTimeout: 0, url: "private",
		}));
		await expect(session.remove!(emoji.id)).rejects.toMatchObject({
			retryAfterMs: 250, message: "Discord emoji rate limit",
		});
		expect(client.delete).toHaveBeenCalledOnce();
	});

	it.each(["app", "server"])("patches only the name of the selected %s emoji", async destination => {
		const {client, session} = setup();
		const name = destination === "app" ? "A1" : "a_B3".repeat(8);
		client.patch.mockResolvedValueOnce({...emoji, name, user: {id}, roles: [guild]});
		const app = destination === "app";
		const result = app ? await session.rename!(emoji.id, name)
			: await session.server!.rename!(guild, emoji.id, name);
		expect(result).toEqual({id: emoji.id, name});
		const scope = app ? `/applications/${id}` : `/guilds/${guild}`;
		expect(client.patch).toHaveBeenCalledExactlyOnceWith(`${scope}/emojis/${emoji.id}`, {body: {name}});
		expect(client.post).not.toHaveBeenCalled();
	});

	it("rejects invalid names, destination and emoji IDs before PATCH", async () => {
		const {client, session} = setup();
		for (const name of ["", "x", "a".repeat(33), "two words", "bad-name", "ab\n", "😄"]) {
			await expect(session.rename!(emoji.id, name)).rejects.toThrow("Invalid");
			await expect(session.server!.rename!(guild, emoji.id, name)).rejects.toThrow("Invalid");
		}
		await expect(session.rename!("../", emoji.name)).rejects.toThrow("Invalid");
		await expect(session.server!.rename!("../", emoji.id, emoji.name)).rejects.toThrow("Invalid");
		await expect(session.server!.rename!(guild, "../", emoji.name)).rejects.toThrow("Invalid");
		expect(client.patch).not.toHaveBeenCalled();
	});

	it("never replays uncertain renames or trusts a mismatched response", async () => {
		const {client, session} = setup();
		const rename = () => session.server!.rename!(guild, emoji.id, emoji.name);
		client.patch.mockRejectedValueOnce(new Error("private"))
			.mockResolvedValueOnce({...emoji, id}).mockResolvedValueOnce({...emoji, name: "unexpected"});
		for (let i = 0; i < 3; i++) {
			await expect(rename()).rejects.toThrow(/^Unconfirmed Discord emoji rename$/);
		}
		expect(client.patch).toHaveBeenCalledTimes(3);
	});

	it("returns only a sanitized retry delay on PATCH rate limits", async () => {
		const {client, session} = setup();
		client.patch.mockRejectedValueOnce(new RateLimitError({
			method: "PATCH", hash: "private", route: "/applications", majorParameter: id,
			scope: "shared", timeToReset: 250, limit: 1, global: false, retryAfter: 250,
			sublimitTimeout: 0, url: "private",
		}));
		await expect(session.rename!(emoji.id, emoji.name)).rejects.toMatchObject({
			retryAfterMs: 250, message: "Discord emoji rate limit",
		});
		expect(client.patch).toHaveBeenCalledOnce();
	});

	it("keeps managed and unavailable app emojis read-only and animated art out of static bindings", async () => {
		const {client, session} = setup();
		client.get.mockResolvedValueOnce({items: [
			{...emoji, managed: true}, {...emoji, available: false}, {...emoji, animated: true},
		]});
		expect(await session.list()).toEqual([
			{...emoji, usable: false, canRename: false}, {...emoji, usable: false, canRename: false},
			{...emoji, usable: false},
		]);
	});
});

describe("Discord application icons", () => {
	it("lists and creates application emojis without exposing uploader details", async () => {
		const route = `/applications/${id}/emojis`;
		const entry = {...emoji, user: {id}};
		const client = {get: vi.fn(async () => ({items: [entry]})), post: vi.fn(async () => entry)};
		const session = applicationEmojis(id, "fake", client);
		expect(await session.list()).toEqual([emoji]);
		expect(client.get).toHaveBeenCalledExactlyOnceWith(route);
		const png = Buffer.from("image");
		expect(await session.create(emoji.name, png)).toEqual(emoji);
		expect(client.post).toHaveBeenCalledExactlyOnceWith(route, {
			body: {name: emoji.name, image: `data:image/png;base64,${png.toString("base64")}`},
		});
	});

	it("distinguishes an app inventory rate limit from an unconfirmed failure", async () => {
		const client = {get: vi.fn(), post: vi.fn()};
		const session = applicationEmojis(id, "fake", client);
		client.get.mockRejectedValueOnce(new RateLimitError({
			method: "GET", hash: "private", route: `/applications/${id}/emojis`, majorParameter: id,
			scope: "shared", timeToReset: 250, limit: 1, global: false, retryAfter: 250,
			sublimitTimeout: 0, url: "private",
		})).mockRejectedValueOnce(new Error("sensitive request"));
		const limited = session.list();
		await expect(limited).rejects.toBeInstanceOf(EmojiRateLimit);
		await expect(limited).rejects.toMatchObject({retryAfterMs: 250, message: "Discord emoji rate limit"});
		await expect(session.list()).rejects.toThrow("Discord emoji inventory unavailable");
		expect(client.get).toHaveBeenCalledTimes(2);
		expect(client.post).not.toHaveBeenCalled();
	});

	it("never treats malformed inventory as empty or repeats a failed POST", async () => {
		const client = {
			get: vi.fn(async () => ({items: [{...emoji, id: "invalid"}]})),
			post: vi.fn(async () => { throw new Error("sensitive request"); }),
		};
		const session = applicationEmojis(id, "fake", client);
		await expect(session.list()).rejects.toThrow("Invalid");
		await expect(session.create(emoji.name, Buffer.alloc(1))).rejects.toThrow("Unconfirmed Discord emoji creation");
		expect(client.post).toHaveBeenCalledOnce();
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
