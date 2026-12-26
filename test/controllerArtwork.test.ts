import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Address, ControllerConfig, InstanceConfig, addPluginConfigFields, type PluginNodeEnvInfo} from "@clusterio/lib";
import {AssetLibrary} from "@solarcloud7/clusterio-asset-library";
import {Check as matches} from "@sinclair/typebox/value";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import loadController from "../controller.js";
import {DiscordBot} from "../discord/index.js";
import {
	ChatEvent, ChatFromDiscordEvent, ExternalEmojisRequest, IconPacksRequest, ImageExportRequest, NOTICE_KINDS,
	PackIconDoctorRequest, plugin, RemoveEmojiRequest, TestNotificationRequest, type ChatKind,
} from "../index.js";
import {IconDoctorRequest} from "../lib/iconReport.js";
import fixture from "./fixtures/chat-relay-v1.json" with {type: "json"};
import {connectTo, decode, pack, publishing, replay} from "./lib/graphicsFixture.js";
import {writeInDiscord} from "./controller.js";
import {controllerContext} from "./fakes.js";
import {mockLogger} from "./logger.js";

const library = vi.hoisted(() => ({state: "installed"}));
vi.mock("../lib/assetLibrary.js", async importOriginal => {
	const {assetLibrary} = await importOriginal<typeof import("../lib/assetLibrary.js")>();
	return {
		get assetLibrary() { return library.state === "installed" ? assetLibrary : undefined; },
		get loadError() { return library.state === "broken" ? new Error("broken") : undefined; },
	};
});

addPluginConfigFields([plugin as PluginNodeEnvInfo]);
const CHANNEL = "111111111111111111";
const GUILD = "222222222222222222";
const APP = "333333333333333333";
const datetime = "2026-12-12T00:00:00.000Z";
const other = {...pack, id: 43};
const art = (name: string) => fixture.icons.find(icon => icon.name === name)!.png;
let directory: string;
type Handler = (request: unknown, src: object) => Promise<unknown>;

beforeEach(async () => {
	vi.useFakeTimers();
	directory = await mkdtemp(join(tmpdir(), "chat-relay-controller-"));
});
afterEach(async () => {
	library.state = "installed";
	vi.restoreAllMocks();
	vi.useRealTimers();
	await rm(directory, {recursive: true, force: true});
});

/** By default Game 1 uses the default pack and Game 2 is assigned another. */
async function start(plugins?: object, games = [[1, null], [2, other.id]]) {
	const inventory = [{id: "900000000000000001", name: "iron_plate"}, {id: "900000000000000002", name: "wave"}];
	const remove = vi.fn(async () => {});
	const session = {
		generation: Symbol("bot"), applicationId: APP, remove,
		list: async () => inventory, create: vi.fn(), rename: vi.fn(),
	};
	const place = {guildId: GUILD, guildName: "Factory", guildIcon: null, channelName: "chat"};
	const access = {label: "#chat", problems: [], place};
	const proto = DiscordBot.prototype;
	vi.spyOn(proto, "connect").mockResolvedValue(true);
	vi.spyOn(proto, "listen").mockResolvedValue(true);
	vi.spyOn(proto, "inspector").mockReturnValue(async () => access);
	vi.spyOn(proto, "checkChannel").mockResolvedValue({...access, verdict: "ok", brief: null});
	vi.spyOn(proto, "emojiSession").mockReturnValue(session);
	const send = vi.spyOn(proto, "send").mockResolvedValue({sent: 1});
	const config = new ControllerConfig("controller");
	config.set("controller.database_directory", directory);
	config.set("controller.default_mod_pack_id", pack.id);
	config.set("chat_relay.default_channel_id", CHANNEL);
	config.set("chat_relay.notify_autosaves", true);
	const instances = new Map(games.map(([id, packId]) => {
		const settings = new InstanceConfig("controller");
		settings.set("instance.name", `Game ${id}`);
		settings.set("factorio.mod_pack_id", packId);
		return [id, {id, status: "running", config: settings}];
	}));
	const handlers = new Map<unknown, Handler>();
	const hook = {attach: vi.fn(), detach: vi.fn()};
	const shutdown = {attach: vi.fn(), detach: vi.fn()};
	const operator = {id: "operator", checkPermission() {}};
	const sendTo = vi.fn(async (_target: object, _event: object) => {});
	const controller = {
		instances, config, hosts: new Map(), modPacks: new Map([[pack.id, pack], [other.id, other]]), sendTo,
		users: new Map([[operator.id, operator]]),
		wsServer: {controlConnections: new Map([[1, {user: operator}]]), hostConnections: new Map()},
		hooks: {
			modPacksUpdated: hook, playerEvent: hook, instanceConfigFieldChanged: hook, instanceStatusChanged: hook,
			hostConnectionEvent: hook, shutdown,
		},
		handle: (type: unknown, handler: Handler) => handlers.set(type, handler),
	};
	const logger = mockLogger();
	const context = controllerContext({controller, plugins, plugin: {name: "chat_relay"}, logger});
	await loadController(context);
	return {
		send, sendTo, inventory, remove, session,
		problems: () => [...logger.warn.mock.calls, ...logger.error.mock.calls].flat(),
		request(type: unknown, request: unknown = {}) {
			return handlers.get(type)!(request, new Address(Address.control, 1));
		},
		async say(message: string, kind: ChatKind, extra: object = {}, id = 1) {
			const json = {instance_name: `Game ${id}`, datetime, message, kind, ...extra};
			expect(matches(ChatEvent.jsonSchema, json)).toBe(true);
			await handlers.get(ChatEvent)!(ChatEvent.fromJSON(json), {id});
			return send.mock.lastCall!;
		},
		async stop() { for (const [, close] of shutdown.attach.mock.calls) { await close(); } },
	};
}

const enabled = (waitFor: () => Promise<unknown>) => ({checkEnabled: () => true, waitFor});
const provider = {catalog: () => undefined, openReader: vi.fn(), onCatalogChanged: () => () => {}};
const scenarios = [
	{name: "the Asset Library is missing", library: "missing", warnings: []},
	{name: "the Asset Library is broken", library: "broken", warnings: [/Asset Library failed to load/]},
	{name: "the Asset Library cannot connect", connect: true, warnings: [/Asset Library connection failed/]},
	{name: "Graphics is not installed", plugins: {checkEnabled: () => false}, warnings: []},
	{
		name: "Graphics failed to start", warnings: [/Asset Library: /],
		plugins: enabled(async () => { throw new Error("offline"); }),
	},
	{name: "no catalog is published yet", plugins: enabled(async () => provider), warnings: []},
];

/** A registry filled from ordinary Clusterio exports by 2.2, for both packs. */
async function writeRegistry(digest = "a".repeat(64)) {
	const file = join(directory, `chat-relay-icons-${APP}.json`);
	const saved = JSON.stringify({
		version: 1, applicationId: APP, icons: [{digest, emojiId: "900000000000000001", name: "iron_plate"}],
		bindings: [pack.id, other.id].map(packId => ({
			packId, category: "item", id: "iron-plate", digest,
			revision: JSON.stringify([packId, "metadata", "sheet"]),
		})),
	});
	await writeFile(file, saved);
	return {file, saved};
}

describe.each(scenarios)("when $name", ({library: state, connect, plugins, warnings}) => {
	it("delivers every message as text, keeps approved emojis and stays quiet", async () => {
		if (state) { library.state = state; }
		if (connect) { vi.spyOn(AssetLibrary, "connect").mockRejectedValue(new Error("private")); }
		const {file, saved} = await writeRegistry();
		const world = await start(plugins);
		const {send, request, say} = world;

		// Discord to the game.
		const bot = send.mock.contexts[0] ?? (await say("Ada: hello", "CHAT"), send.mock.contexts[0]);
		await writeInDiscord(bot, {channelId: CHANNEL, authorName: "Bob", content: "hi"});
		expect(world.sendTo.mock.calls.map(([, event]) => event)).toEqual(
			[expect.any(ChatFromDiscordEvent), expect.any(ChatFromDiscordEvent)]);

		// Every game notice, including those that would carry artwork, from both packs.
		for (const id of [1, 2]) {
			for (const kind of ["JOIN", "LEAVE", "KICK", "AUTOSAVE", "DEATH", "ROCKET"] as const) {
				expect(await say(`${kind} happened`, kind, {}, id)).toEqual(
					[CHANNEL, `[Game ${id}] ${kind} happened`, undefined, undefined]);
			}
			const achievement = {id: "first-step", title: "First step"};
			const [, title, card] = await say("Ada unlocked First step", "ACHIEVEMENT", {achievement}, id);
			expect(title).toBe(`[Game ${id}] Ada unlocked First step`);
			expect(card).toEqual({...achievement, description: undefined});
			expect(await say("Research done", "RESEARCH", {technology: "mining-productivity"}, id)).toEqual(
				[CHANNEL, `[Game ${id}] Research done`, undefined, undefined]);
			expect((await say("Ada: \\[gps=1,2,nauvis\\]", "CHAT", {}, id))[1]).toContain("(1, 2)");
		}
		for (const kind of NOTICE_KINDS) {
			send.mockClear();
			await request(TestNotificationRequest,
				new TestNotificationRequest(kind, null, CHANNEL, null, GUILD, "{content}"));
			expect(send, kind).toHaveBeenCalledOnce();
			expect(JSON.stringify(send.mock.lastCall)).not.toContain("con\":");
			await vi.advanceTimersByTimeAsync(10_000);
		}

		// The dashboard gets an empty source instead of an error. A direct check explains the state.
		expect(await request(IconPacksRequest)).toEqual([]);
		expect(await request(ImageExportRequest)).toEqual({achievements: 0, research: 0, pack: undefined});
		for (const report of [
			await request(PackIconDoctorRequest, {packId: pack.id}), await request(IconDoctorRequest, {instanceId: 2}),
		] as {rows: object[]; steps: string[]}[]) {
			expect(report.rows).toEqual([]);
			expect(report.steps).toEqual([expect.stringContaining("emojis already added keep working")]);
			expect(report.steps.join(" ")).not.toMatch(/remove|delete|upload|sync/i);
		}

		// Other emojis stay manageable and the registered one stays protected.
		const [, {id, name}] = world.inventory;
		expect(await request(ExternalEmojisRequest)).toMatchObject({emojis: [{id, name}]});
		await request(RemoveEmojiRequest, {applicationId: APP, id, oldName: name});
		expect(world.remove).toHaveBeenCalledExactlyOnceWith(id);

		// Several reconciliation passes neither drop the approved emoji nor repeat a warning.
		await vi.advanceTimersByTimeAsync(1_000_000);
		await request(PackIconDoctorRequest, {packId: pack.id});
		await request(IconDoctorRequest, {instanceId: 2});
		for (const game of [1, 2]) {
			expect((await say("Ada: \\[item=iron-plate\\]", "CHAT", {}, game))[1])
				.toBe(`[Game ${game}] Ada: <:iron_plate:900000000000000001> Iron plate`);
		}
		expect(await readFile(file, "utf8")).toBe(saved);
		expect(world.session.create).not.toHaveBeenCalled();
		expect(world.problems()).toEqual(warnings.map(text => expect.stringMatching(text)));
		await world.stop();
	});
});

it("links newly published artwork for chat through the background watcher without a Discord upload", async () => {
	const iron = fixture.icons.find(icon => icon.name === "iron-plate")!;
	const initial = replay([iron]);
	const assets = publishing(initial);
	connectTo(assets.provider);
	const {file} = await writeRegistry((await initial.getInventory(["item"]))[0].digest);
	const {session, say, request, stop} = await start();
	await request(PackIconDoctorRequest, {packId: pack.id});
	const next = replay([iron, {...iron, name: "plate-copy"}]);
	assets.publish(next);
	await vi.advanceTimersByTimeAsync(2_500);
	// Queue a read behind the watcher so filesystem operations have finished.
	await request(PackIconDoctorRequest, {packId: pack.id});
	expect(JSON.parse(await readFile(file, "utf8")).bindings).toHaveLength(3);
	expect((await say("Ada: \\[item=plate-copy\\]", "CHAT"))[1]).toContain("<:iron_plate:900000000000000001>");
	expect(next.getIcon).not.toHaveBeenCalled();
	expect(session.create).not.toHaveBeenCalled();
	await stop();
});

it("fills gaps for the default pack even before the first game is created", async () => {
	const iron = fixture.icons.find(icon => icon.name === "iron-plate")!;
	const reader = replay([iron, {...iron, name: "plate-copy"}]);
	connectTo(publishing(reader).provider);
	const {file} = await writeRegistry((await reader.getInventory(["item"]))[0].digest);
	const {session, request, stop} = await start(undefined, []);
	await vi.advanceTimersByTimeAsync(2_500);
	await request(PackIconDoctorRequest, {packId: pack.id});
	expect(JSON.parse(await readFile(file, "utf8")).bindings).toContainEqual(
		expect.objectContaining({packId: pack.id, id: "plate-copy"}),
	);
	expect(session.create).not.toHaveBeenCalled();
	await stop();
});

it("keeps a game on another mod pack working while the default pack has a catalog", async () => {
	connectTo(publishing().provider);
	const {file, saved} = await writeRegistry();
	const {say, request, stop} = await start();
	const report = await request(PackIconDoctorRequest, {packId: pack.id}) as {counts: object};
	expect(report.counts).toMatchObject({changed: 1});
	await request(IconDoctorRequest, {instanceId: 2});
	const item = "Ada: \\[item=iron-plate\\]";
	// Game 1's export image differs from the catalog. Game 2 has no catalog to compare with.
	expect((await say(item, "CHAT", {}, 1))[1]).toBe("[Game 1] Ada: Iron plate");
	expect((await say(item, "CHAT", {}, 2))[1]).toBe("[Game 2] Ada: <:iron_plate:900000000000000001> Iron plate");
	expect(await say("Research done", "RESEARCH", {technology: "mining-productivity"}, 2)).toEqual(
		[CHANNEL, "[Game 2] Research done", undefined, undefined]);
	expect((await say("Research done", "RESEARCH", {technology: "mining-productivity"}, 1))[2])
		.toHaveProperty("researchIcon");
	expect(await readFile(file, "utf8")).toBe(saved);
	await stop();
});

it("announces an achievement from a 2.2 host using only the default catalog’s artwork", async () => {
	connectTo(publishing().provider);
	const {say, request, problems, stop} = await start();
	expect(await request(IconPacksRequest)).toEqual([{id: pack.id, name: undefined}]);
	const announce = async (id: string, instance: number) => {
		const [, message, card] = await say("Ada unlocked it", "ACHIEVEMENT", {
			achievement: {id, title: "First step", icon: art("nauvis")},
		}, instance);
		expect(message).toBe(`[Game ${instance}] Ada unlocked it`);
		return card;
	};
	const card = await announce("first-step", 1);
	const icon = card && "icon" in card ? card.icon! : "";
	expect(decode(icon).data.equals(decode(art("first-step")).data)).toBe(true);
	expect(await announce("modded", 1)).not.toHaveProperty("icon");
	// This game uses another pack, so it must not borrow the default artwork.
	expect(await announce("first-step", 2)).not.toHaveProperty("icon");
	await vi.advanceTimersByTimeAsync(1_000_000);
	expect(problems()).toEqual([]);
	await stop();
});

it("announces without artwork when the asset service hangs, and uses it once it answers", async () => {
	const {provider: assets, open} = publishing();
	let answer = () => {};
	const snapshot = await open();
	open.mockImplementation(() => new Promise(resolve => { answer = () => resolve(snapshot); }));
	connectTo(assets);
	const {send, say, problems, stop} = await start();
	const achievement = {id: "first-step", title: "First step"};
	const pending = [
		say("Research done", "RESEARCH", {technology: "mining-productivity"}),
		say("Ada unlocked it", "ACHIEVEMENT", {achievement}),
	];
	await vi.advanceTimersByTimeAsync(4_999);
	expect(send).not.toHaveBeenCalled();
	// Chat does not wait for the artwork of an earlier event.
	expect((await say("Ada: hello", "CHAT"))[1]).toBe("[Game 1] Ada: hello");
	await vi.advanceTimersByTimeAsync(1);
	await Promise.all(pending);
	expect(send.mock.calls.slice(1).map(([, message, card]) => [message, card])).toEqual([
		["[Game 1] Research done", undefined],
		["[Game 1] Ada unlocked it", {...achievement, description: undefined}],
	]);
	answer();
	await vi.advanceTimersByTimeAsync(0);
	expect((await say("Research done", "RESEARCH", {technology: "mining-productivity"}))[2])
		.toHaveProperty("researchIcon");
	expect(problems()).toEqual([]);
	await stop();
});

it.each(["RESEARCH", "ACHIEVEMENT"] as const)("sends a %s test when the asset service hangs", async kind => {
	const {provider: assets, open} = publishing();
	open.mockImplementation(() => new Promise(() => {}));
	connectTo(assets);
	const {send, request, stop} = await start();
	const pending = request(TestNotificationRequest,
		new TestNotificationRequest(kind, null, CHANNEL, null, GUILD, "{content}"));
	await vi.advanceTimersByTimeAsync(5_000);
	expect(send).toHaveBeenCalledOnce();
	await pending;
	await stop();
});
