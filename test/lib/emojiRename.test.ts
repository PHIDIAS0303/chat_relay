import {exportedIconLookup} from "../../lib/exportedIcons.js";
import {publishing} from "./graphicsFixture.js";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Address, MessageRequest} from "@clusterio/lib";
import {Check as matches} from "@sinclair/typebox/value";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {
	ExternalEmojisRequest, RemoveEmojiRequest, RenameEmojiRequest, plugin,
	REMOVE_EMOJI_PERMISSION, RENAME_EMOJI_PERMISSION, SERVER_EMOJI_PERMISSION,
} from "../../index.js";
import {checkedUser} from "../fakes.js";
import {skipWaits} from "./skipWaits.js";
import {EmojiRateLimit} from "../../discord/emojis.js";
import {IconRegistry} from "../../lib/iconRegistry.js";
import {IconSync} from "../../lib/iconSync.js";
import {emojiName} from "../../lib/iconTiles.js";

const app = "100000000000000001";
const guild = "100000000000000002";
const external = {id: "100000000000000003", name: "external"};
const registered = {id: "100000000000000004", name: "manually_renamed"};
const locked = {id: "100000000000000005", name: "reserved", canRename: false};
const otherBot = "100000000000000006";
const oldUpload = {id: "100000000000000007", name: "old_upload"};
const pending = {id: "100000000000000008", name: "plate_abcdef12"};
const orphan = {id: "100000000000000009", name: emojiName("f".repeat(64))};
const renamed = {id: external.id, name: "Factory_2"};
let directory: string;

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "chat-relay-rename-"));
});
afterEach(async () => {
	vi.restoreAllMocks();
	await rm(directory, {recursive: true, force: true});
});

function change(serverId?: string, emoji = external, name = renamed.name) {
	return new RenameEmojiRequest(app, emoji.id, emoji.name, name, serverId, serverId && "Guild");
}

function removal(serverId?: string, emoji = external) {
	return new RemoveEmojiRequest(app, emoji.id, emoji.name, serverId, serverId && "Guild");
}

async function setup() {
	const registry = async (applicationId: string, id: string, serverId?: string) => {
		const file = new IconRegistry(directory, applicationId, serverId);
		const data = await file.read();
		data.icons.push(
			{digest: "a".repeat(64), emojiId: id, name: serverId ? "iron_aaaaaaaa" : undefined},
			{digest: "abcdef12".repeat(8), emojiId: null, name: serverId ? pending.name : undefined},
		);
		await file.write(data);
	};
	await registry(app, registered.id);
	await registry(app, registered.id, guild);
	await registry(otherBot, oldUpload.id, guild);
	const application = [
		{...external}, registered, locked, orphan, {...pending, name: emojiName("abcdef12".repeat(8))},
	];
	const server = {
		id: guild, applicationId: app, canCreate: false, canRename: true, capacity: 50, used: 6, name: "Guild",
		emojis: [external, registered, oldUpload, pending, orphan, locked].map(value => ({canRename: true, ...value})),
	};
	const list = vi.fn(async () => application);
	const inventory = vi.fn(async () => server);
	const rename = vi.fn(async (id: string, name: string) => ({id, name}));
	const renameServer = vi.fn(async (_serverId: string, id: string, name: string) => ({id, name}));
	const remove = vi.fn(async (_id: string) => {});
	const removeServer = vi.fn(async (_serverId: string, _id: string) => {});
	const session = {applicationId: app, generation: Symbol("bot"), list, rename, remove, create: vi.fn(),
		server: {inventory, rename: renameServer, remove: removeServer, create: vi.fn()}};
	const current = {session};
	const check = vi.fn();
	const pack = vi.fn(() => { throw new Error("No artwork"); });
	const engine = new IconSync(
		{directory, session: () => current.session, pack, packById: pack, mayManage: vi.fn(), warn: vi.fn()},
		exportedIconLookup(directory, publishing().provider, vi.fn()));
	return {
		engine, current, check, list, inventory, rename, renameServer, remove, removeServer, server, application, pack,
	};
}

describe("removing one external emoji", () => {
	it("requires a separate opt-in permission in addition to all rename permissions", () => {
		expect(plugin.permissions).toContainEqual(expect.objectContaining({
			name: "chat_relay.emojis.remove", grantByDefault: false,
		}));
		expect(plugin.messages).toContain(RemoveEmojiRequest);
		for (const serverId of [undefined, guild]) {
			const message = new MessageRequest(1, new Address(Address.control, 1),
				new Address(Address.controller, 0), "test", {serverId});
			const checkPermission = vi.fn();
			const user = checkedUser({checkPermission});
			RenameEmojiRequest.permission(user, message);
			const required = checkPermission.mock.calls.flat();
			checkPermission.mockClear();
			RemoveEmojiRequest.permission(user, message);
			expect(checkPermission.mock.calls.flat()).toEqual([...required, REMOVE_EMOJI_PERMISSION]);
		}
	});

	it("requires an exact app or named server and only one ID and old name", () => {
		for (const serverId of [undefined, guild]) {
			const json = JSON.parse(JSON.stringify(removal(serverId)));
			expect(matches(RemoveEmojiRequest.jsonSchema, json)).toBe(true);
			expect(RemoveEmojiRequest.fromJSON(json)).toEqual(removal(serverId));
			for (const extra of [{applicationId: ""}, {id: 3}, {oldName: "-"}, {ids: []}, {serverName: ""}]) {
				expect(matches(RemoveEmojiRequest.jsonSchema, {...json, ...extra})).toBe(false);
			}
		}
		const appOnly = JSON.parse(JSON.stringify(removal()));
		expect(matches(RemoveEmojiRequest.jsonSchema, {...appOnly, serverId: guild})).toBe(false);
		expect(matches(RemoveEmojiRequest.jsonSchema, {...appOnly, serverName: "Guild"})).toBe(false);
	});

	it.each([undefined, guild])("removes only the confirmed external emoji on %s", async serverId => {
		const {engine, check, remove, removeServer, application, server, pack} = await setup();
		const write = vi.spyOn(IconRegistry.prototype, "write");
		for (const entry of (serverId ? server.emojis : application).slice(1)) {
			await expect(engine.remove(check, removal(serverId, entry))).rejects.toThrow();
		}
		for (const changed of [{id: otherBot}, {oldName: "External"}, {applicationId: otherBot},
			{serverName: "Changed"}, {serverId: otherBot}]) {
			await expect(engine.remove(check, Object.assign(removal(serverId), changed))).rejects.toThrow();
		}
		await expect(engine.remove(check, removal(serverId))).resolves.toBeUndefined();
		expect(remove.mock.calls).toEqual(serverId ? [] : [[external.id]]);
		expect(removeServer.mock.calls).toEqual(serverId ? [[guild, external.id]] : []);
		expect(pack).not.toHaveBeenCalled();
		expect(write).not.toHaveBeenCalled();
	});

	it("protects pending app names and other bots' server names even on untracked IDs", async () => {
		const {engine, check, remove, removeServer, application, server} = await setup();
		const appFile = new IconRegistry(directory, app);
		const appData = await appFile.read();
		appData.icons[0].pendingName = "iron";
		await appFile.write(appData);
		const serverFile = new IconRegistry(directory, otherBot, guild);
		const serverData = await serverFile.read();
		serverData.icons[0].name = "iron_ore";
		await serverFile.write(serverData);
		application[0].name = "IRON";
		server.emojis[0].name = "Iron_Ore";
		for (const serverId of [undefined, guild]) {
			const entry = serverId ? server.emojis[0] : application[0];
			expect((await engine.external(check, serverId)).emojis).toEqual([]);
			await expect(engine.remove(check, removal(serverId, entry))).rejects.toThrow();
			await expect(engine.rename(check, change(serverId, entry))).rejects.toThrow();
		}
		expect(remove).not.toHaveBeenCalled();
		expect(removeServer).not.toHaveBeenCalled();
	});

	it("rechecks access and session, failing closed on changed permissions and unreadable journals", async () => {
		const {engine, check, current, inventory, server, removeServer} = await setup();
		inventory.mockImplementationOnce(async () => {
			check.mockImplementation(() => { throw new Error("Denied"); });
			return server;
		});
		await expect(engine.remove(check, removal(guild))).rejects.toThrow();
		check.mockReset();
		inventory.mockImplementationOnce(async () => {
			current.session = {...current.session, generation: Symbol("rotated")};
			return server;
		});
		await expect(engine.remove(check, removal(guild))).rejects.toThrow();
		await writeFile(join(directory, `chat-relay-icons-${otherBot}-${guild}.json`), "{");
		await expect(engine.remove(check, removal(guild))).rejects.toThrow();
		expect(removeServer).not.toHaveBeenCalled();
	});

	it("serializes with renames and never retries an uncertain removal", async () => {
		const {engine, check, remove, removeServer, rename, application} = await setup();
		rename.mockImplementationOnce(async () => {
			application[0].name = renamed.name;
			return renamed;
		});
		const first = engine.rename(check, change());
		const next = engine.remove(check, removal());
		await expect(first).resolves.toEqual(renamed);
		await expect(next).rejects.toThrow("changed");
		expect(remove).not.toHaveBeenCalled();
		removeServer.mockRejectedValueOnce(new EmojiRateLimit(1000));
		await expect(engine.remove(check, removal(guild))).rejects.toThrow(/^Could not confirm emoji removal/);
		expect(removeServer).toHaveBeenCalledOnce();
	});
});

describe("renaming external emojis", () => {
	it("uses a separate opt-in permission for both the list and a single rename", () => {
		expect(plugin.permissions).toContainEqual(expect.objectContaining({
			name: "chat_relay.emojis.rename", grantByDefault: false,
		}));
		const checkPermission = vi.fn();
		const message = (data: object) => new MessageRequest(1, new Address(Address.control, 1),
			new Address(Address.controller, 0), "test", data);
		for (const request of [ExternalEmojisRequest, RenameEmojiRequest]) {
			expect(plugin.messages).toContain(request);
			for (const serverId of [undefined, guild]) {
				checkPermission.mockClear();
				request.permission(checkedUser({checkPermission}), message({serverId}));
				expect(checkPermission.mock.calls.flat()).toEqual(expect.arrayContaining([
					"core.controller.update_config", "chat_relay.icons.manage", "chat_relay.channel.check",
					RENAME_EMOJI_PERMISSION, ...(serverId ? [SERVER_EMOJI_PERMISSION] : []),
				]));
			}
		}
	});

	it("validates exact IDs and a single 2–32 character ASCII name on the wire", () => {
		const json = JSON.parse(JSON.stringify(change(guild)));
		expect(matches(RenameEmojiRequest.jsonSchema, json)).toBe(true);
		expect(RenameEmojiRequest.fromJSON(json)).toEqual(change(guild));
		expect(matches(ExternalEmojisRequest.jsonSchema, {})).toBe(true);
		for (const invalid of [{serverId: ""}, {id: 3}, {applicationId: null}, {oldName: ""}, {ids: []}]) {
			expect(matches(RenameEmojiRequest.jsonSchema, {...json, ...invalid})).toBe(false);
		}
		for (const name of ["a", "", "a".repeat(33), "on e", "name-", "naïve", "ab\n"]) {
			expect(matches(RenameEmojiRequest.jsonSchema, {...json, name})).toBe(false);
		}
		for (const name of ["a_", "A".repeat(32)]) {
			expect(matches(RenameEmojiRequest.jsonSchema, {...json, name})).toBe(true);
		}
	});

	it("retries a limited inventory read with fresh permissions but never replays a rename", async () => {
		const waited = skipWaits();
		const {engine, check, list, inventory, renameServer} = await setup();
		list.mockRejectedValueOnce(new EmojiRateLimit(1000));
		expect((await engine.external(check)).emojis).toEqual([external]);
		expect(list).toHaveBeenCalledTimes(2);
		inventory.mockRejectedValueOnce(new EmojiRateLimit(1000));
		renameServer.mockRejectedValueOnce(new EmojiRateLimit(1000));
		await expect(engine.rename(check, change(guild))).rejects.toThrow("Could not confirm");
		expect(inventory).toHaveBeenCalledTimes(2);
		expect(renameServer).toHaveBeenCalledOnce();
		expect(waited()).toBe(2000);
	});

	it("requires the server name and ID to still match on rename", async () => {
		const {engine, check, server, renameServer} = await setup();
		expect(await engine.external(check, guild)).toMatchObject({serverName: "Guild"});
		server.name = "Another name";
		await expect(engine.rename(check, change(guild))).rejects.toThrow();
		expect(renameServer).not.toHaveBeenCalled();
	});

	it.each([undefined, guild])("lists editable external emojis and renames one on %s", async serverId => {
		const {engine, check, inventory, list, rename, renameServer, pack} = await setup();
		const write = vi.spyOn(IconRegistry.prototype, "write");
		const result = await engine.external(check, serverId);
		expect(result).toEqual({
			applicationId: app, serverId, serverName: serverId && "Guild", canRename: true, emojis: [external],
		});
		expect(matches(ExternalEmojisRequest.Response.jsonSchema, result)).toBe(true);
		expect(rename).not.toHaveBeenCalled();
		expect(renameServer).not.toHaveBeenCalled();
		expect(await engine.rename(check, change(serverId))).toEqual(renamed);
		expect(rename.mock.calls).toEqual(serverId ? [] : [[external.id, renamed.name]]);
		expect(renameServer.mock.calls).toEqual(serverId ? [[guild, external.id, renamed.name]] : []);
		expect(list).toHaveBeenCalledTimes(serverId ? 0 : 2);
		expect(inventory).toHaveBeenCalledTimes(serverId ? 2 : 0);
		expect(write).not.toHaveBeenCalled();
		expect(pack).not.toHaveBeenCalled();
	});

	it.each([undefined, guild])("rejects protected IDs, stale names and collisions on %s", async id => {
		const {engine, check, rename, renameServer, application, server} = await setup();
		for (const entry of (id ? server.emojis : application).slice(1)) {
			await expect(engine.rename(check, change(id, entry))).rejects.toThrow();
		}
		for (const name of ["RESERVED", pending.name, orphan.name, "iron_aaaaaaaa", "", "naïve", external.name]) {
			await expect(engine.rename(check, change(id, external, name))).rejects.toThrow();
		}
		await expect(engine.rename(check, change(id, {...external, name: "External"}))).rejects.toThrow();
		await expect(engine.rename(check, new RenameEmojiRequest(otherBot, external.id, external.name,
			renamed.name, id))).rejects.toThrow();
		expect(rename).not.toHaveBeenCalled();
		expect(renameServer).not.toHaveBeenCalled();
	});

	it("does not trust stale Discord permissions, wrong guilds or mismatched application IDs", async () => {
		const {engine, check, server, renameServer} = await setup();
		server.canRename = false;
		server.emojis[0].canRename = false;
		expect(await engine.external(check, guild)).toMatchObject({canRename: false, emojis: []});
		await expect(engine.rename(check, change(guild))).rejects.toThrow();
		server.emojis[0].canRename = true;
		expect(await engine.external(check, guild)).toMatchObject({canRename: true, emojis: [external]});
		server.applicationId = otherBot;
		await expect(engine.rename(check, change(guild))).rejects.toThrow();
		server.applicationId = app;
		server.id = otherBot;
		await expect(engine.rename(check, change(guild))).rejects.toThrow();
		expect(renameServer).not.toHaveBeenCalled();
	});

	it("checks access before listing and again after the inventory resolves", async () => {
		const {engine, check, inventory, renameServer, server, current} = await setup();
		const deny = () => { throw new Error("Denied"); };
		check.mockImplementationOnce(deny);
		await expect(engine.external(check, guild)).rejects.toThrow();
		expect(inventory).not.toHaveBeenCalled();
		inventory.mockImplementationOnce(async () => { check.mockImplementation(deny); return server; });
		await expect(engine.rename(check, change(guild))).rejects.toThrow();
		check.mockReset();
		inventory.mockImplementationOnce(async () => {
			current.session = {...current.session, generation: Symbol("rotated")};
			return server;
		});
		await expect(engine.rename(check, change(guild))).rejects.toThrow();
		expect(renameServer).not.toHaveBeenCalled();
	});

	it("serializes concurrent requests and checks the old name again before the next write", async () => {
		const {engine, check, rename, application} = await setup();
		rename.mockImplementationOnce(async () => {
			application[0].name = renamed.name;
			return renamed;
		});
		const first = engine.rename(check, change());
		const next = engine.rename(check, change(undefined, external, "Other"));
		await expect(first).resolves.toEqual(renamed);
		await expect(next).rejects.toThrow("changed");
		expect(rename).toHaveBeenCalledOnce();
	});

	it("fails closed on unreadable registries and ambiguous writes, without retries or raw errors", async () => {
		const {engine, check, rename, renameServer} = await setup();
		await writeFile(join(directory, `chat-relay-icons-${app}-${guild}.json`), "{");
		await expect(engine.external(check, guild)).rejects.toThrow();
		await expect(engine.rename(check, change(guild))).rejects.toThrow();
		expect(renameServer).not.toHaveBeenCalled();
		rename.mockRejectedValueOnce(new Error("private details"));
		await expect(engine.rename(check, change())).rejects.toThrow(/^Could not confirm emoji rename/);
		expect(rename).toHaveBeenCalledOnce();
		rename.mockResolvedValueOnce({...renamed, id: guild});
		await expect(engine.rename(check, change())).rejects.toThrow(/^Could not confirm emoji rename/);
		expect(rename).toHaveBeenCalledTimes(2);
	});
});
