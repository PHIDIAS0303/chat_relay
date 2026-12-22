import type {ControllerPluginContext} from "@clusterio/controller";
import {AssetLibrary} from "@solarcloud7/clusterio-asset-library";
import {Check as matches} from "@sinclair/typebox/value";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import loadController from "../controller.js";
import {DiscordBot} from "../discord/index.js";
import {ChatEvent, IconPacksRequest, ImageExportRequest} from "../index.js";
import {Relay} from "../relay.js";
import fixture from "./fixtures/chat-relay-v1.json" with {type: "json"};
import {pack, publishing} from "./lib/graphicsFixture.js";
import {mockLogger} from "./logger.js";

const other = {...pack, id: 43};
const art = (name: string) => fixture.icons.find(icon => icon.name === name)!.png;
const pixels = (png?: string) => png && Buffer.from(png, "base64").subarray(0, 24);

/** The controller half with two instances: 1 uses the default pack and 2 is assigned another. */
async function start() {
	vi.spyOn(DiscordBot.prototype, "connect").mockResolvedValue(true);
	vi.spyOn(DiscordBot.prototype, "listen").mockResolvedValue(true);
	const chat = vi.spyOn(Relay.prototype, "chat").mockResolvedValue();
	const handlers = new Map<unknown, (request: unknown, src: {id: number}) => Promise<unknown>>();
	const hook = {attach: vi.fn(), detach: vi.fn()};
	const shutdown = {attach: vi.fn(), detach: vi.fn()};
	const instances = new Map([[1, null], [2, other.id]].map(([id, packId]) => [id, {
		id, status: "running", config: new Map([["factorio.mod_pack_id", packId], ["instance.name", `Game ${id}`]]),
	}]));
	const settings = new Map<string, unknown>([["controller.default_mod_pack_id", pack.id]]);
	const config = Object.assign(settings, {on: vi.fn()});
	const controller = {
		instances, config, hosts: new Map(), modPacks: new Map([[pack.id, pack], [other.id, other]]),
		hooks: {
			modPacksUpdated: hook, playerEvent: hook, instanceConfigFieldChanged: hook, instanceStatusChanged: hook,
			hostConnectionEvent: hook, shutdown,
		},
		handle: (type: unknown, handler: never) => handlers.set(type, handler),
	};
	const logger = mockLogger();
	await loadController({controller, plugin: {name: "chat_relay"}, logger} as unknown as ControllerPluginContext);
	return {
		chat, logger,
		send: (type: unknown, request: unknown = {}, id = 1) => handlers.get(type)!(request, {id}),
		async stop() { for (const [, close] of shutdown.attach.mock.calls) { await close(); } },
	};
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

it("keeps relaying text when the Asset Library cannot connect", async () => {
	vi.spyOn(AssetLibrary, "connect").mockRejectedValue(new Error("private failure"));
	const {chat, logger, send, stop} = await start();
	expect(await send(IconPacksRequest)).toEqual([]);
	expect(await send(ImageExportRequest)).toEqual({achievements: 0, research: 0, pack: undefined});
	const event = {instance_name: "Nauvis", datetime: "2026-12-12T00:00:00.000Z"};
	await send(ChatEvent, ChatEvent.fromJSON({...event, message: "Ada: hello", kind: "CHAT"}));
	await send(ChatEvent, ChatEvent.fromJSON({
		...event, message: "Ada unlocked", kind: "ACHIEVEMENT", achievement: {id: "first-step", title: "First step"},
	}));
	expect(chat.mock.calls.map(([, , message, , card]) => [message, card])).toEqual([
		["Ada: hello", undefined], ["Ada unlocked", {id: "first-step", title: "First step", description: undefined}],
	]);
	expect(logger.warn.mock.calls.flat().filter(text => text.includes("Asset"))).toEqual([
		"[Chat Relay] Asset Library connection failed. Icons are disabled.",
	]);
	await stop();
});

it("announces an achievement from an older host with only the default catalog’s artwork", async () => {
	vi.spyOn(AssetLibrary, "connect").mockResolvedValue(publishing().provider);
	const {chat, send, stop} = await start();
	expect(await send(IconPacksRequest)).toEqual([{id: pack.id, name: undefined}]);
	const announce = async (id: string, instance: number) => {
		const json = {
			instance_name: "Nauvis", datetime: "2026-12-12T00:00:00.000Z", message: "Ada unlocked", kind: "ACHIEVEMENT",
			achievement: {id, title: "First step", icon: art("nauvis")},
		} as const;
		expect(matches(ChatEvent.jsonSchema, json)).toBe(true);
		await send(ChatEvent, ChatEvent.fromJSON(json), instance);
		return chat.mock.lastCall![4] as {title: string; icon?: string};
	};
	const card = await announce("first-step", 1);
	expect(card.title).toBe("First step");
	expect(card.icon).toBeDefined();
	expect(card.icon).not.toBe(art("nauvis"));
	expect(pixels(card.icon)).toEqual(pixels(art("first-step")));
	expect(await announce("modded", 1)).not.toHaveProperty("icon");
	// This instance uses another pack, so it must not borrow the default artwork.
	expect(await announce("first-step", 2)).not.toHaveProperty("icon");
	await stop();
});
