import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {Address} from "@clusterio/lib";
import {applicationEmojis} from "../discord/emojis.js";
import {DiscordBot, type ApplicationEmoji, type EmojiSession} from "../discord/index.js";
import {
	AppEmojiNamesRequest, ApplyIconSyncRequest, ExternalEmojisRequest, IconJobRequest, PackIconDoctorRequest,
	PlanIconSyncRequest, RemoveAppIconRequest, RemoveEmojiRequest, RemoveServerIconRequest, RenameEmojiRequest,
	type IconJob,
} from "../index.js";
import {IconRegistry} from "../lib/iconRegistry.js";
import {emojiName} from "../lib/iconTiles.js";
import {fromControl, fromInstance, modPack, operator, startController} from "./controller.js";

const files = vi.hoisted(() => ({directory: ""}));
vi.mock("../lib/exportedIcons.js", async original => {
	const {exportedIconLookup} = await original<typeof import("../lib/exportedIcons.js")>();
	const {artwork} = await import("./lib/graphicsFixture.js");
	return {
		exportedIconLookup: (...[, , warn]: Parameters<typeof exportedIconLookup>) => (
			exportedIconLookup(files.directory, artwork(), warn)
		),
	};
});

const app = "100000000000000001";
const guild = "100000000000000002";
const external = {id: "100000000000000003", name: "external"};
const plate = {category: "item", id: "iron-plate"} as const;
const copper = {category: "item", id: "copper-plate"} as const;
const target = {packId: 42};

const READ_PACKS = ["core.controller.get_config", "core.mod_pack.list", "chat_relay.channel.check"];
const MANAGE = ["core.controller.update_config", "chat_relay.icons.manage"];
const SERVER = "chat_relay.server_emojis.manage";
const RENAME = [...READ_PACKS, ...MANAGE, "chat_relay.emojis.rename"];
const EVERYTHING = [
	...RENAME, SERVER, "chat_relay.emojis.remove", "chat_relay.icons.remove", "chat_relay.server_emojis.remove",
];

beforeEach(async () => {
	files.directory = await mkdtemp(join(tmpdir(), "chat-relay-controller-"));
	// Only the requests under test read an inventory. The scheduled checks have tests of their own.
	vi.stubEnv("CHAT_RELAY_ICON_RECONCILE", "false");
});
afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	await rm(files.directory, {recursive: true, force: true});
});

/** Ada may do everything. `world.during` runs while Discord is answering the next inventory request. */
async function setup() {
	const emojis: Record<"app" | "server", ApplicationEmoji[]> = {
		app: [{...external}], server: [{...external, canRename: true}],
	};
	const world = {during: undefined as (() => void) | undefined, reads: 0};
	const read = <T>(answer: () => T) => async () => {
		world.reads += 1;
		const {during} = world;
		world.during = undefined;
		during?.();
		return structuredClone(answer());
	};
	let next = 0;
	const add = (list: ApplicationEmoji[], name: string) => {
		const emoji = {id: `20000000000000000${next}`, name, canRename: true};
		next += 1;
		list.push(emoji);
		return {id: emoji.id, name};
	};
	const change = (list: ApplicationEmoji[], id: string, name: string) => {
		list.find(emoji => emoji.id === id)!.name = name;
		return {id, name};
	};
	const drop = (list: ApplicationEmoji[], id: string) => {
		list.splice(list.findIndex(emoji => emoji.id === id), 1);
	};
	const writes = {
		create: vi.fn(async (name: string, _png: Buffer) => add(emojis.app, name)),
		rename: vi.fn(async (id: string, name: string) => change(emojis.app, id, name)),
		remove: vi.fn(async (id: string) => drop(emojis.app, id)),
		createServer: vi.fn(async (_guild: string, name: string, _png: Buffer) => add(emojis.server, name)),
		renameServer: vi.fn(async (_guild: string, id: string, name: string) => change(emojis.server, id, name)),
		removeServer: vi.fn(async (_guild: string, id: string) => drop(emojis.server, id)),
	};
	const session: EmojiSession = {
		applicationId: app, generation: Symbol("bot"), list: read(() => emojis.app),
		create: writes.create, rename: writes.rename, remove: writes.remove,
		server: {
			inventory: read(() => ({
				id: guild, name: "Factory", applicationId: app, capacity: 50, used: emojis.server.length,
				canCreate: true, canRename: true, emojis: emojis.server,
			})),
			create: writes.createServer, rename: writes.renameServer, remove: writes.removeServer,
		},
	};
	vi.spyOn(DiscordBot.prototype, "connect").mockResolvedValue(true);
	vi.spyOn(DiscordBot.prototype, "listen").mockResolvedValue(true);
	// A bot that was closed has no session, as for the real one.
	vi.spyOn(DiscordBot.prototype, "emojiSession").mockImplementation(function(this: DiscordBot) {
		return Reflect.get(this, "closed") ? undefined : session;
	});
	const cluster = await startController({
		settings: {"controller.database_directory": files.directory, "controller.default_mod_pack_id": 42},
		instances: [{id: 1}], packs: [modPack()],
	});
	const ada = operator("ada", EVERYTHING);
	const bob = operator("bob", EVERYTHING);
	const {users, wsServer: {controlConnections}} = cluster.controller;
	for (const [i, user] of [ada, bob].entries()) {
		users.set(user.id, user);
		controlConnections.set(i + 1, {user});
	}

	const finished = (src = fromControl()) => vi.waitFor(async () => {
		const {job}: {job?: IconJob} = await cluster.call(new IconJobRequest(), src);
		if (!job || job.state === "running" || job.state === "stopping") { throw new Error("Unfinished"); }
		return job;
	});
	/** Add the plate through the controller, and return what identifies it in a removal. */
	async function upload(serverId?: string) {
		const plan = await cluster.call(new PlanIconSyncRequest(target, [plate], serverId));
		await cluster.call(new ApplyIconSyncRequest(plan.id));
		expect((await finished()).state).toBe("complete");
		const report = await cluster.call(new PackIconDoctorRequest(42, serverId));
		const {emojiId, emojiName: name, removal} = report.rows.find((row: {id: string}) => row.id === plate.id);
		return [app, emojiId, name, 42, plate, removal.fingerprint] as const;
	}
	function forget() {
		world.reads = 0;
		for (const write of Object.values(writes)) { write.mockClear(); }
	}
	const written = () => Object.entries(writes).flatMap(([name, {mock}]) => mock.calls.map(() => name));
	return {...cluster, world, writes, written, forget, emojis, ada, bob, upload, finished, controlConnections};
}
type World = Awaited<ReturnType<typeof setup>>;
type Send = (request: object, src?: Address) => Promise<unknown>;

/** Start a reviewed upload, and reject unless it completes. */
async function apply({finished}: World, send: Send, reviewId: string) {
	await send(new ApplyIconSyncRequest(reviewId));
	const {state} = await finished();
	if (state !== "complete") { throw new Error(`Sync ${state}`); }
}

interface Case {
	name: string;
	/** Every permission the request takes, and no other. */
	needs: string[];
	/** What it changes on Discord. */
	writes: (keyof World["writes"])[];
	/** Registry and Discord state from before the request, and the request itself. */
	arrange: (world: World) => Promise<(send: Send) => Promise<unknown>>;
	/** Follows the account and not its connection: the operator may close the dashboard meanwhile. */
	background?: boolean;
}
const request = (message: object): Case["arrange"] => async () => send => send(message);

const cases: Case[] = [
	{name: "list external app emojis", needs: RENAME, writes: [], arrange: request(new ExternalEmojisRequest())},
	{
		name: "list external server emojis", needs: [...RENAME, SERVER], writes: [],
		arrange: request(new ExternalEmojisRequest(guild)),
	},
	{
		name: "rename an app emoji", needs: RENAME, writes: ["rename"],
		arrange: request(new RenameEmojiRequest(app, external.id, external.name, "renamed")),
	},
	{
		name: "rename a server emoji", needs: [...RENAME, SERVER], writes: ["renameServer"],
		arrange: request(new RenameEmojiRequest(app, external.id, external.name, "renamed", guild, "Factory")),
	},
	{
		name: "remove an external app emoji", needs: [...RENAME, "chat_relay.emojis.remove"], writes: ["remove"],
		arrange: request(new RemoveEmojiRequest(app, external.id, external.name)),
	},
	{
		name: "remove an external server emoji", needs: [...RENAME, SERVER, "chat_relay.emojis.remove"],
		writes: ["removeServer"],
		arrange: request(new RemoveEmojiRequest(app, external.id, external.name, guild, "Factory")),
	},
	{
		name: "remove an app icon", needs: [...READ_PACKS, ...MANAGE, "chat_relay.icons.remove"], writes: ["remove"],
		async arrange({upload}) {
			const removal = new RemoveAppIconRequest(...await upload());
			return send => send(removal);
		},
	},
	{
		name: "remove a server icon", needs: [...READ_PACKS, ...MANAGE, SERVER, "chat_relay.server_emojis.remove"],
		writes: ["removeServer"],
		async arrange({upload}) {
			const removal = new RemoveServerIconRequest(...await upload(guild), guild, "Factory");
			return send => send(removal);
		},
	},
	{
		name: "apply readable app emoji names", needs: RENAME, writes: ["rename"],
		async arrange({upload, emojis, call}) {
			const [, id] = await upload();
			// An app emoji from before readable names.
			const registry = new IconRegistry(files.directory, app);
			const data = await registry.read();
			delete data.icons[0].name;
			await registry.write(data);
			emojis.app.find(emoji => emoji.id === id)!.name = emojiName(data.icons[0].digest);
			const changes = await call(new AppEmojiNamesRequest(app, 42, false));
			expect(changes).toHaveLength(1);
			return send => send(new AppEmojiNamesRequest(app, 42, false, changes));
		},
	},
	{
		name: "review an app upload", needs: [...MANAGE, "core.mod_pack.list"], writes: [], background: true,
		arrange: request(new PlanIconSyncRequest(target, [plate])),
	},
	{
		name: "review an app upload for an instance", needs: MANAGE, writes: [], background: true,
		arrange: request(new PlanIconSyncRequest(1, [plate])),
	},
	{
		name: "review a server upload", needs: [...MANAGE, "core.mod_pack.list", SERVER], writes: [], background: true,
		arrange: request(new PlanIconSyncRequest(target, [plate], guild)),
	},
	{
		name: "apply an app upload", needs: [...MANAGE, "core.mod_pack.list"], writes: ["create"], background: true,
		async arrange(world) {
			const {id} = await world.call(new PlanIconSyncRequest(target, [plate]));
			return send => apply(world, send, id);
		},
	},
	{
		name: "apply a server upload", needs: [...MANAGE, "core.mod_pack.list", SERVER], writes: ["createServer"],
		background: true,
		async arrange(world) {
			const {id} = await world.call(new PlanIconSyncRequest(target, [plate], guild));
			return send => apply(world, send, id);
		},
	},
];

describe.each(cases)("Emoji management: $name", ({needs, writes, arrange, background}) => {
	/** Send the request, and change something while Discord answers its first inventory read. */
	async function interrupted(change: (world: World) => void) {
		const world = await setup();
		const run = await arrange(world);
		world.forget();
		world.world.during = () => change(world);
		await expect(run(world.call)).rejects.toThrow();
		// It had passed the first check, and stopped before the first write.
		expect(world.world.during).toBeUndefined();
		expect(world.written()).toEqual([]);
	}

	it("runs with exactly the permissions it needs", async () => {
		const world = await setup();
		const run = await arrange(world);
		world.forget();
		world.ada.permissions = new Set(needs);
		await run(world.call);
		expect(world.written()).toEqual(writes);
	});

	it.each(needs)("stops when %s is revoked during the request", async permission => {
		await interrupted(({ada}) => ada.permissions.delete(permission));
	});

	it("stops when the account is deleted during the request", async () => {
		await interrupted(({ada}) => { ada.isDeleted = true; });
		await interrupted(({ada, controller}) => controller.users.delete(ada.id));
	});

	it("stops when the controller shuts down during the request", async () => {
		// Shutdown waits for a running sync, which waits for this answer.
		await interrupted(({hooks}) => { void hooks.shutdown.invoke(); });
	});

	if (!background) {
		it("stops when the connection closes or changes hands during the request", async () => {
			await interrupted(({controlConnections}) => controlConnections.delete(1));
			await interrupted(({controlConnections, bob}) => controlConnections.set(1, {user: bob}));
		});
	}

	it("refuses any source but a known control connection, before asking Discord", async () => {
		const world = await setup();
		const run = await arrange(world);
		world.forget();
		const denied = /control connection|Missing icon operator/;
		for (const src of [fromInstance(1), new Address(Address.host, 1), fromControl(9)]) {
			await expect(run(message => world.call(message, src))).rejects.toThrow(denied);
		}
		expect(world.world.reads).toBe(0);
		expect(world.written()).toEqual([]);
	});

	it("checks the account that sent the request, not another one that is connected", async () => {
		const world = await setup();
		const run = await arrange(world);
		world.forget();
		world.bob.permissions.clear();
		await expect(run(message => world.call(message, fromControl(2)))).rejects.toThrow();
		expect(world.written()).toEqual([]);
	});
});

describe("External emojis", () => {
	it.each([
		["a deleted account", ({ada}: World) => { ada.isDeleted = true; }],
		["a shutdown", ({hooks}: World) => { void hooks.shutdown.invoke(); }],
	])("tell the operator that they are unavailable after %s", async (_event, change) => {
		const world = await setup();
		world.world.during = () => change(world);
		await expect(world.call(new ExternalEmojisRequest())).rejects.toThrow("Emoji management unavailable");
	});
});

describe("Icon sync jobs", () => {
	it("belong to the operator who reviewed them", async () => {
		const {call, finished, writes, logger} = await setup();
		const bob = fromControl(2);
		const {id} = await call(new PlanIconSyncRequest(target, [plate]));
		await expect(call(new ApplyIconSyncRequest(id), bob)).rejects.toThrow("Unknown icon review");
		expect(writes.create).not.toHaveBeenCalled();

		const uploading = Promise.withResolvers<ApplicationEmoji>();
		writes.create.mockReturnValueOnce(uploading.promise);
		await call(new ApplyIconSyncRequest(id));
		await vi.waitFor(() => expect(writes.create).toHaveBeenCalledOnce());
		// Knowing the ID is not enough to see the job of somebody else, or to stop it.
		expect(await call(new IconJobRequest(id), bob)).toEqual({job: undefined});
		expect((await call(new IconJobRequest())).job).toMatchObject({id, state: "running", created: 0, total: 1});
		uploading.resolve({id: "300000000000000000", name: writes.create.mock.calls[0][0]});
		expect(await finished()).toMatchObject({id, state: "complete", created: 1});
		expect(logger.verbose).toHaveBeenCalledWith(
			expect.stringMatching(/Icon sync \w{8} by ada complete \(1 created\)/),
		);
	});

	it("stop between uploads when their operator cancels, and before a shutdown finishes", async () => {
		for (const stop of [
			({call}: World, id: string) => call(new IconJobRequest(id)),
			({hooks}: World) => { void hooks.shutdown.invoke(); },
		]) {
			const world = await setup();
			const {id} = await world.call(new PlanIconSyncRequest(target, [plate, copper]));
			world.writes.create.mockImplementationOnce(async name => {
				void stop(world, id);
				const emoji = {id: "300000000000000000", name};
				world.emojis.app.push(emoji);
				return emoji;
			});
			await world.call(new ApplyIconSyncRequest(id));
			expect(await world.finished()).toMatchObject({state: "cancelled", created: 1, total: 2});
			expect(world.writes.create).toHaveBeenCalledOnce();
			vi.restoreAllMocks();
		}
	});

	it("warn about a failure without repeating what Discord said", async () => {
		const {call, finished, writes, logger} = await setup();
		const {id} = await call(new PlanIconSyncRequest(target, [plate], guild));
		// The session takes out what Discord said, so the failure has to pass through a real one.
		const refuse = async () => { throw new Error("private response"); };
		const {server} = applicationEmojis(app, "", {get: refuse, post: refuse});
		writes.createServer.mockImplementationOnce(server!.create);
		await call(new ApplyIconSyncRequest(id));
		expect((await finished()).state).toBe("failed");
		expect(logger.warn).toHaveBeenCalledWith(
			expect.stringMatching(new RegExp(String.raw`by ada on server ${guild} failed \(0 created\)`)),
		);
		expect(JSON.stringify(Object.values(logger).map(({mock}) => mock.calls))).not.toContain("private response");
	});
});
