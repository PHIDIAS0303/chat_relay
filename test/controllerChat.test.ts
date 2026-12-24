import {describe, expect, it, vi} from "vitest";
import type {DiscordMessage} from "../discord/index.js";
import {ActiveModPackEvent, ChatEvent, ChatFromDiscordEvent} from "../index.js";
import {AtlasClient} from "../lib/atlas.js";
import {AtlasShareRequest} from "../lib/pings.js";
import {fromInstance, modPack, writeInDiscord, type InstanceSetup} from "./controller.js";
import {CHAT, isolated, NOW, OTHER, setup} from "./controllerSetup.js";

vi.mock("../lib/exportedIcons.js", () => import("./publishedIcons.js"));
isolated();

const PNG_BASE64 = /^iVBORw0KGgo/;

describe("Lines from an instance", () => {
	const line = (message: string, extra: Partial<Omit<ChatEvent, "constructor">> = {}) => (
		Object.assign(new ChatEvent("Payload name", NOW.toISOString(), message, "CHAT"), extra)
	);

	it.each([
		["default", {}, "coop", CHAT, true],
		["saved coordinates", {"chat_relay.ping_coordinates": "coordinates"}, "coop", CHAT, true],
		["legacy", {"chat_relay.ping_coordinates": "map-preview"}, "coop", CHAT, true],
		["disabled", {"chat_relay.ping_maps": false}, "coop", CHAT, false],
		["legacy disabled", {"chat_relay.ping_coordinates": "map-preview", "chat_relay.ping_maps": false},
			"coop", CHAT, false],
		["missing share", {"chat_relay.ping_maps": true}, "", CHAT, false],
		["different route", {}, "coop", OTHER, false],
	] as const)("sends GPS text with a map only when allowed (%s)", async (_, fields, share, channel, attach) => {
		vi.stubEnv("CHAT_RELAY_ATLAS_URL", "https://atlas.invalid/v1/ping");
		vi.stubEnv("CHAT_RELAY_ATLAS_TOKEN", "test");
		vi.stubEnv("CHAT_RELAY_ATLAS_SHARE", share);
		vi.stubEnv("CHAT_RELAY_ATLAS_CHANNEL", channel);
		vi.stubEnv("CHAT_RELAY_ATLAS_INSTANCE", "1");
		vi.stubEnv("CHAT_RELAY_ATLAS_WORLD", "test-world");
		const jpeg = Buffer.from([255, 216, 255, 217]);
		const request = vi.fn(async () => new Response(jpeg, {headers: {
			"content-type": "image/jpeg", "content-length": "4", "x-atlas-size": "512x512",
			"x-atlas-instance": "1", "x-atlas-channel": CHAT, "x-atlas-share": "coop", "x-atlas-world": "test-world",
		}}));
		vi.stubGlobal("fetch", request);
		const {call, bot} = await setup(fields);
		expect(await call(new AtlasShareRequest())).toBe(Boolean(share && channel === CHAT));
		bot.inspect.mockResolvedValue({label: "#chat", problems: [], canAttach: true});
		await call(line("Ada: here \\[gps=1,2,nauvis\\]", {atlasWorld: "test-world"}), fromInstance(1));
		expect(request).toHaveBeenCalledTimes(attach ? 1 : 0);
		expect(bot.send).toHaveBeenCalledExactlyOnceWith(CHAT, expect.stringContaining("Nauvis (1, 2)"),
			attach ? {mapJpeg: jpeg} : undefined, expect.any(Function));
	});

	it.each(["coordinates", "map-preview", "as-typed", "off"])("checks Atlas for readable GPS (%s)", async mode => {
		const lookup = vi.spyOn(AtlasClient.prototype, "forPing").mockReturnValue(undefined);
		const {call, bot} = await setup({"chat_relay.ping_coordinates": mode});
		const message = "Ada: here \\[gps=1,2,nauvis\\]";
		await call(line(message), fromInstance(1));
		expect(lookup).not.toHaveBeenCalled();
		await call(line(message, {atlasWorld: "test-world"}), fromInstance(1));
		if (mode === "coordinates" || mode === "map-preview") {
			expect(lookup).toHaveBeenCalledExactlyOnceWith({
				point: {x: 1, y: 2, surface: "nauvis"}, instanceId: 1, worldId: "test-world", sentAt: NOW.getTime(),
			}, expect.any(Function));
			expect(bot.send.mock.calls[1][1]).toContain("Nauvis (1, 2)");
		} else {
			expect(lookup).not.toHaveBeenCalled();
		}
	});

	it("take the instance from the connection, and are dropped when it is unknown", async () => {
		const {call, bot, logged} = await setup({"chat_relay.message_template": "[{instance_name}] {content}"});
		await call(line("Ada: hello"), fromInstance(9));
		expect(bot.send).not.toHaveBeenCalled();
		expect(logged().join("\n")).not.toContain("hello");
		await call(line("Ada: hello"), fromInstance(1));
		expect(bot.send).toHaveBeenCalledOnce();
		expect(bot.send.mock.calls[0].slice(0, 2)).toEqual([CHAT, "[Instance 1] Ada: hello"]);
	});

	it("show the mod pack that the game has loaded, not the one that is set for its next start", async () => {
		const {call, bot} = await setup({
			"chat_relay.message_template": "[{instance_modpack}] {content}", "controller.default_mod_pack_id": 42,
		}, [{id: 1}], [modPack(42)]);
		await call(line("Ada: before"), fromInstance(1));
		await call(new ActiveModPackEvent("Space Age"), fromInstance(1));
		await call(line("Ada: after"), fromInstance(1));
		expect(bot.send.mock.calls.map(([, text]) => text)).toEqual([
			"[Pack 42] Ada: before", "[Space Age] Ada: after",
		]);
	});

	it("fill a join template, and fall back to the shared one for a host that reports no values", async () => {
		const {call, bot} = await setup({
			"chat_relay.message_template": "[{instance_name}] {content}",
			"chat_relay.template_player_joins": "Welcome {user} ({online})",
		});
		const said = "**`Ada`** joined the game · 2 online";
		await call(line(said, {kind: "JOIN", values: {player: "Ada", online: 2}}), fromInstance(1));
		await call(line(said, {kind: "JOIN"}), fromInstance(1));
		expect(bot.send.mock.calls.map(([, text]) => text)).toEqual(["Welcome Ada (2)", `[Instance 1] ${said}`]);
	});

	it("sends separate events for a legacy host without a transfer identity", async () => {
		const {call, bot} = await setup({}, [{id: 1}, {id: 2}]);
		await call(line("Ada left", {kind: "LEAVE"}), fromInstance(1));
		await call(line("Ada joined", {kind: "JOIN"}), fromInstance(2));
		expect(bot.send.mock.calls.map(([, text]) => text)).toEqual(["Ada left", "Ada joined"]);
	});

	it.each([
		["2026-01-02T03:04:05.000Z", "03:04:05"],
		["2026-01-02T03:04:05+02:00", "01:04:05"],
		// Without a zone, or without a date, the line gets the time it arrived.
		["2026-01-02 03:04:05", "05:06:07"],
		["yesterday", "05:06:07"],
		["", "05:06:07"],
	])("stamped %j are posted with %s", async (datetime, clock) => {
		const {call, bot} = await setup({"chat_relay.message_template": "{utctime:T} {content}"});
		await call(line("Ada: hello", {datetime}), fromInstance(1));
		expect(bot.send.mock.calls[0][1]).toBe(`${clock} Ada: hello`);
	});

	const achievement = {id: "getting-on-track", title: "Getting on track", icon: "from-host"};
	const cards = async (instances: InstanceSetup[], event: ChatEvent) => {
		const {call, bot} = await setup(
			{"controller.default_mod_pack_id": 42}, instances,
			// The second pack exists and has no catalog.
			[modPack(), modPack(43)],
		);
		bot.send.mockClear();
		await call(event, fromInstance(1));
		expect(bot.send).toHaveBeenCalledOnce();
		return bot.send.mock.calls[0][2];
	};

	it("show an achievement with artwork from the instance's own pack only, never from the host", async () => {
		const event = line("unlocked", {kind: "ACHIEVEMENT", achievement});
		const {icon: _icon, ...text} = achievement;
		const card = await cards([{id: 1}], event);
		expect(card).toEqual({...text, icon: expect.stringMatching(PNG_BASE64)});
		// Another pack's artwork can show something else under the same name.
		expect(await cards([{id: 1, settings: {"factorio.mod_pack_id": 43}}], event)).toEqual(text);
		const unknown = {...achievement, id: "unknown"};
		expect(await cards([{id: 1}], line("unlocked", {kind: "ACHIEVEMENT", achievement: unknown})))
			.toEqual({...text, id: "unknown"});
	});

	it("show research with its technology, and as text without artwork", async () => {
		const technology = "mining-productivity-3";
		const event = line("researched", {kind: "RESEARCH", technology});
		expect(await cards([{id: 1}], event)).toEqual({researchIcon: expect.stringMatching(PNG_BASE64)});
		expect(await cards([{id: 1, settings: {"factorio.mod_pack_id": 43}}], event)).toBeUndefined();
		// Fields that belong to another kind of line are ignored.
		expect(await cards([{id: 1}], line("Ada: hi", {technology, achievement}))).toBeUndefined();
	});
});

describe("Lines from Discord", () => {
	it.each([["[D]", "[D]"], [null, ""]])("carry the in-game prefix %j as %j", async (prefix, sent) => {
		const {controller, bot} = await setup(
			{"chat_relay.in_game_prefix": prefix}, [{id: 1}, {id: 2, status: "stopped"}],
		);
		const message: DiscordMessage = {channelId: CHAT, authorName: "Ada", content: "hello"};
		await writeInDiscord(bot.connect.mock.contexts[0], message);
		expect(controller.sendTo.mock.calls).toEqual([
			[{instanceId: 1}, new ChatFromDiscordEvent("Ada", "hello", sent)],
		]);
	});
});
