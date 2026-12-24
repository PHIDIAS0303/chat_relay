import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {ControllerPluginContext} from "@clusterio/controller";
import {Address, ControllerConfig, InstanceConfig, addPluginConfigFields} from "@clusterio/lib";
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
import {decode, pack, publishing} from "./lib/graphicsFixture.js";
import {mockLogger} from "./logger.js";

const library = vi.hoisted(() => ({state: "installed"}));
vi.mock("../lib/assetLibrary.js", async importOriginal => {
	const {assetLibrary} = await importOriginal<typeof import("../lib/assetLibrary.js")>();
	return {
		get assetLibrary() { return library.state === "installed" ? assetLibrary : undefined; },
		get loadError() { return library.state === "broken" ? new Error("broken") : undefined; },
	};
});

addPluginConfigFields([plugin] as never);
const CHANNEL = "111111111111111111";
const GUILD = "222222222222222222";
const APP = "333333333333333333";
const datetime = "2026-12-12T00:00:00.000Z";
const other = {...pack, id: 43};
const art = (name: string) => fixture.icons.find(icon => icon.name === name)!.png;
let directory: string;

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

/** Two running games. Game 1 uses the default pack and Game 2 is assigned another. */
async function start(plugins?: object) {
	const inventory = [{id: "900000000000000001", name: "iron_plate"}, {id: "900000000000000002", name: "wave"}];
	const remove = vi.fn(async () => {});
	const session = {
		generation: Symbol("bot"), applicationId: APP, remove,
		list: async () => inventory, create: vi.fn(), rename: vi.fn(),
	};
	const access = {label: "#chat", problems: [], place: {guildId: GUILD}};
	const proto = DiscordBot.prototype;
	vi.spyOn(proto, "connect").mockResolvedValue(true);
	vi.spyOn(proto, "listen").mockResolvedValue(true);
	vi.spyOn(proto, "inspector").mockReturnValue(async () => access as never);
	vi.spyOn(proto, "checkChannel").mockResolvedValue({verdict: "ok", place: {guildId: GUILD}} as never);
	vi.spyOn(proto, "emojiSession").mockReturnValue(session);
	const send = vi.spyOn(proto, "send").mockResolvedValue({sent: 1});
	const config = new ControllerConfig("controller");
	config.set("controller.database_directory", directory);
	config.set("controller.default_mod_pack_id", pack.id);
	config.set("chat_relay.default_channel_id", CHANNEL);
	config.set("chat_relay.notify_autosaves", true);
	const instances = new Map([[1, null], [2, other.id]].map(([id, packId]) => {
		const settings = new InstanceConfig("controller");
		settings.set("instance.name", `Game ${id}`);
		settings.set("factorio.mod_pack_id", packId);
		return [id, {id, status: "running", config: settings}];
	}));
	const handlers = new Map<unknown, (request: unknown, src: object) => Promise<unknown>>();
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
		handle: (type: unknown, handler: never) => handlers.set(type, handler),
	};
	const logger = mockLogger();
	const context = {controller, plugins, plugin: {name: "chat_relay"}, logger};
	await loadController(context as unknown as ControllerPluginContext);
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
async function writeRegistry() {
	const digest = "a".repeat(64);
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
		await (bot as unknown as {onMessage(message: object): Promise<void>})
			.onMessage({channelId: CHANNEL, authorName: "Bob", content: "hi"});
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

it("keeps a game on another mod pack working while the default pack has a catalog", async () => {
	vi.spyOn(AssetLibrary, "connect").mockResolvedValue(publishing().provider);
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
	vi.spyOn(AssetLibrary, "connect").mockResolvedValue(publishing().provider);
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
	vi.spyOn(AssetLibrary, "connect").mockResolvedValue(assets);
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
	vi.spyOn(AssetLibrary, "connect").mockResolvedValue(assets);
	const {send, request, stop} = await start();
	const pending = request(TestNotificationRequest,
		new TestNotificationRequest(kind, null, CHANNEL, null, GUILD, "{content}"));
	await vi.advanceTimersByTimeAsync(5_000);
	expect(send).toHaveBeenCalledOnce();
	await pending;
	await stop();
});
