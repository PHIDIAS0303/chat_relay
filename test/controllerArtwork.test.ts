import {readFile, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {AssetLibrary} from "@solarcloud7/clusterio-asset-library";
import {afterEach, describe, expect, vi} from "vitest";
import {DiscordBot} from "../discord/index.js";
import {
	ChatEvent, ChatFromDiscordEvent, ExternalEmojisRequest, IconPacksRequest, ImageExportRequest, NOTICE_KINDS,
	PackIconDoctorRequest, RemoveEmojiRequest, TestNotificationRequest, type ChatKind,
} from "../index.js";
import {IconDoctorRequest} from "../lib/iconReport.js";
import {fromInstance, operator, writeInDiscord} from "./controller.js";
import {CHAT, GUILD, it as base} from "./controllerFixtures.js";
import fixture from "./fixtures/chat-relay-v1.json" with {type: "json"};
import {connectTo, decode, pack, publishing, replay} from "./lib/graphicsFixture.js";

const library = vi.hoisted(() => ({state: "installed"}));
vi.mock("../lib/assetLibrary.js", async importOriginal => {
	const {assetLibrary} = await importOriginal<typeof import("../lib/assetLibrary.js")>();
	return {
		get assetLibrary() { return library.state === "installed" ? assetLibrary : undefined; },
		get loadError() { return library.state === "broken" ? new Error("broken") : undefined; },
	};
});

const APP = "444444444444444444";
const datetime = "2026-12-12T00:00:00.000Z";
const other = {...pack, id: 43};
const art = (name: string) => fixture.icons.find(icon => icon.name === name)!.png;

afterEach(() => { library.state = "installed"; });

/** By default, two running games. Game 1 uses the default pack and Game 2 is assigned another. */
const it = base.extend("open", ({start, bot}) => async (
	graphics?: () => unknown, games = [[1, null], [2, other.id]],
) => {
	const inventory = [{id: "900000000000000001", name: "iron_plate"}, {id: "900000000000000002", name: "wave"}];
	const remove = vi.fn(async () => {});
	const session = {
		generation: Symbol("bot"), applicationId: APP, remove,
		list: async () => inventory, create: vi.fn(), rename: vi.fn(),
	};
	vi.spyOn(DiscordBot.prototype, "emojiSession").mockReturnValue(session);
	const {controller, call, logger} = await start({
		"controller.default_mod_pack_id": pack.id, "chat_relay.notify_autosaves": true,
		"chat_relay.message_template": "[{instance_name}] {content}",
	}, {
		instances: games.map(([id, packId]) => (
			{id: id!, settings: {"instance.name": `Game ${id}`, "factorio.mod_pack_id": packId}}
		)),
		packs: [pack, other],
		// Resolve at plugins.waitFor, so a thrown lookup becomes a rejected promise.
		others: graphics && {get graphics() { return graphics(); }},
	});
	const user = {...operator("operator"), checkPermission() {}};
	controller.users.set(user.id, user);
	controller.wsServer.controlConnections.set(1, {user});
	return {
		send: bot.send, sendTo: controller.sendTo, inventory, remove, session, call,
		problems: () => [...logger.warn.mock.calls, ...logger.error.mock.calls].flat(),
		async say(message: string, kind: ChatKind, extra: object = {}, id = 1) {
			const json = {instance_name: `Game ${id}`, datetime, message, kind, ...extra};
			await call(ChatEvent.fromJSON(json), fromInstance(id));
			return bot.send.mock.lastCall!;
		},
	};
});

const provider = {catalog: () => undefined, openReader: vi.fn(), onCatalogChanged: () => () => {}};
const scenarios = [
	{name: "the Asset Library is missing", library: "missing", warnings: []},
	{name: "the Asset Library is broken", library: "broken", warnings: [/Asset Library failed to load/]},
	{name: "the Asset Library cannot connect", connect: true, warnings: [/Asset Library connection failed/]},
	{name: "Graphics is not installed", warnings: []},
	// Clusterio gives nothing for a plugin that did not load.
	{name: "Graphics failed to start", graphics: () => undefined, warnings: [/Asset Library: /]},
	{
		name: "the Graphics lookup rejects", graphics: () => { throw new Error("offline"); },
		// Both the image reader and the plugin event registry query an enabled plugin.
		warnings: [/Asset Library: .*graphics failed/, /graphics: chatRelay could not be read/],
	},
	{name: "no catalog is published yet", graphics: () => provider, warnings: []},
];

/** A registry filled from ordinary Clusterio exports by 2.2, for both packs. */
async function writeRegistry(directory: string, digest = "a".repeat(64)) {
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

describe.each(scenarios)("when $name", ({library: state, connect, graphics, warnings}) => {
	it("delivers every message as text, keeps approved emojis and stays quiet", async ({open, directory}) => {
		if (state) { library.state = state; }
		if (connect) { vi.spyOn(AssetLibrary, "connect").mockRejectedValue(new Error("private")); }
		const {file, saved} = await writeRegistry(directory);
		const world = await open(graphics);
		const {send, call, say} = world;

		// Discord to the game.
		const bot = send.mock.contexts[0] ?? (await say("Ada: hello", "CHAT"), send.mock.contexts[0]);
		await writeInDiscord(bot, {channelId: CHAT, authorName: "Bob", content: "hi"});
		expect(world.sendTo.mock.calls.map(([, event]) => event)).toEqual(
			[expect.any(ChatFromDiscordEvent), expect.any(ChatFromDiscordEvent)]);

		// Every game notice, including those that would carry artwork, from both packs.
		for (const id of [1, 2]) {
			for (const kind of ["JOIN", "LEAVE", "KICK", "AUTOSAVE", "DEATH", "ROCKET"] as const) {
				expect(await say(`${kind} happened`, kind, {}, id)).toEqual(
					[CHAT, `[Game ${id}] ${kind} happened`, undefined, undefined]);
			}
			const achievement = {id: "first-step", title: "First step"};
			const [, title, card] = await say("Ada unlocked First step", "ACHIEVEMENT", {achievement}, id);
			expect(title).toBe(`[Game ${id}] Ada unlocked First step`);
			expect(card).toEqual({...achievement, description: undefined});
			expect(await say("Research done", "RESEARCH", {technology: "mining-productivity"}, id)).toEqual(
				[CHAT, `[Game ${id}] Research done`, undefined, undefined]);
			expect((await say("Ada: \\[gps=1,2,nauvis\\]", "CHAT", {}, id))[1]).toContain("(1, 2)");
		}
		for (const kind of NOTICE_KINDS) {
			send.mockClear();
			await call(new TestNotificationRequest(kind, null, CHAT, null, GUILD, "{content}"));
			expect(send, kind).toHaveBeenCalledOnce();
			expect(JSON.stringify(send.mock.lastCall)).not.toContain("con\":");
			await vi.advanceTimersByTimeAsync(10_000);
		}

		// The dashboard gets an empty source instead of an error. A direct check explains the state.
		expect(await call(new IconPacksRequest())).toEqual([]);
		expect(await call(new ImageExportRequest())).toEqual({achievements: 0, research: 0, pack: undefined});
		for (const report of [
			await call(new PackIconDoctorRequest(pack.id)), await call(new IconDoctorRequest(2)),
		]) {
			expect(report.rows).toEqual([]);
			expect(report.steps).toEqual([expect.stringContaining("emojis already added keep working")]);
			expect(report.steps.join(" ")).not.toMatch(/remove|delete|upload|sync/i);
		}

		// Other emojis stay manageable and the registered one stays protected.
		const [, {id, name}] = world.inventory;
		expect(await call(new ExternalEmojisRequest())).toMatchObject({emojis: [{id, name}]});
		await call(new RemoveEmojiRequest(APP, id, name));
		expect(world.remove).toHaveBeenCalledExactlyOnceWith(id);

		// Several reconciliation passes neither drop the approved emoji nor repeat a warning.
		await vi.advanceTimersByTimeAsync(1_000_000);
		await call(new PackIconDoctorRequest(pack.id));
		await call(new IconDoctorRequest(2));
		for (const game of [1, 2]) {
			expect((await say("Ada: \\[item=iron-plate\\]", "CHAT", {}, game))[1])
				.toBe(`[Game ${game}] Ada: <:iron_plate:900000000000000001> Iron plate`);
		}
		expect(await readFile(file, "utf8")).toBe(saved);
		expect(world.session.create).not.toHaveBeenCalled();
		expect(world.problems()).toEqual(warnings.map(text => expect.stringMatching(text)));
	});
});

it("links newly published artwork for chat through the background watcher without a Discord upload", async (
	{open, directory},
) => {
	const iron = fixture.icons.find(icon => icon.name === "iron-plate")!;
	const initial = replay([iron]);
	const assets = publishing(initial);
	connectTo(assets.provider);
	const {file} = await writeRegistry(directory, (await initial.getInventory(["item"]))[0].digest);
	const {session, say, call} = await open();
	await call(new PackIconDoctorRequest(pack.id));
	const next = replay([iron, {...iron, name: "plate-copy"}]);
	assets.publish(next);
	await vi.advanceTimersByTimeAsync(2_500);
	// Queue a read behind the watcher so filesystem operations have finished.
	await call(new PackIconDoctorRequest(pack.id));
	expect(JSON.parse(await readFile(file, "utf8")).bindings).toHaveLength(3);
	expect((await say("Ada: \\[item=plate-copy\\]", "CHAT"))[1]).toContain("<:iron_plate:900000000000000001>");
	expect(next.getIcon).not.toHaveBeenCalled();
	expect(session.create).not.toHaveBeenCalled();
});

it("fills gaps for the default pack even before the first game is created", async ({open, directory}) => {
	const iron = fixture.icons.find(icon => icon.name === "iron-plate")!;
	const reader = replay([iron, {...iron, name: "plate-copy"}]);
	connectTo(publishing(reader).provider);
	const {file} = await writeRegistry(directory, (await reader.getInventory(["item"]))[0].digest);
	const {session, call} = await open(undefined, []);
	await vi.advanceTimersByTimeAsync(2_500);
	await call(new PackIconDoctorRequest(pack.id));
	expect(JSON.parse(await readFile(file, "utf8")).bindings).toContainEqual(
		expect.objectContaining({packId: pack.id, id: "plate-copy"}),
	);
	expect(session.create).not.toHaveBeenCalled();
});

it("keeps a game on another mod pack working while the default pack has a catalog", async ({open, directory}) => {
	connectTo(publishing().provider);
	const {file, saved} = await writeRegistry(directory);
	const {say, call} = await open();
	const report = await call(new PackIconDoctorRequest(pack.id));
	expect(report.counts).toMatchObject({changed: 1});
	await call(new IconDoctorRequest(2));
	const item = "Ada: \\[item=iron-plate\\]";
	// Game 1's export image differs from the catalog. Game 2 has no catalog to compare with.
	expect((await say(item, "CHAT", {}, 1))[1]).toBe("[Game 1] Ada: Iron plate");
	expect((await say(item, "CHAT", {}, 2))[1]).toBe("[Game 2] Ada: <:iron_plate:900000000000000001> Iron plate");
	expect(await say("Research done", "RESEARCH", {technology: "mining-productivity"}, 2)).toEqual(
		[CHAT, "[Game 2] Research done", undefined, undefined]);
	expect((await say("Research done", "RESEARCH", {technology: "mining-productivity"}, 1))[2])
		.toHaveProperty("researchIcon");
	expect(await readFile(file, "utf8")).toBe(saved);
});

it("announces an achievement from a 2.2 host using only the default catalog’s artwork", async ({open}) => {
	connectTo(publishing().provider);
	const {say, call, problems} = await open();
	expect(await call(new IconPacksRequest())).toEqual([{id: pack.id, name: undefined}]);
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
});

it("announces without artwork when the asset service hangs, and uses it once it answers", async ({open}) => {
	const {provider: assets, open: read} = publishing();
	let answer = () => {};
	const snapshot = await read();
	read.mockImplementation(() => new Promise(resolve => { answer = () => resolve(snapshot); }));
	connectTo(assets);
	const {send, say, problems} = await open();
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
});

it.for(["RESEARCH", "ACHIEVEMENT"] as const)("sends a %s test when the asset service hangs", async (kind, {open}) => {
	const {provider: assets, open: read} = publishing();
	read.mockImplementation(() => new Promise(() => {}));
	connectTo(assets);
	const {send, call} = await open();
	const pending = call(new TestNotificationRequest(kind, null, CHAT, null, GUILD, "{content}"));
	await vi.advanceTimersByTimeAsync(5_000);
	expect(send).toHaveBeenCalledOnce();
	await pending;
});
