import {describe, expect, vi} from "vitest";
import {DiscordBot} from "../discord/index.js";
import {ChatEvent, type ChatKind} from "../index.js";
import type {Actor} from "../lib/chatMessages.js";
import {TEMPLATES} from "../lib/templates.js";
import {fromInstance} from "./controller.js";
import {CHAT as chat, GUILD as guild, it as base, OTHER as other} from "./controllerFixtures.js";

const maintenance = "444444444444444444";
const both = {
	"chat_relay.separate_maintenance_channel": true,
	"chat_relay.default_maintenance_channel_id": maintenance,
	"chat_relay.maintenance_player_joins": true, "chat_relay.both_player_joins": true,
	"chat_relay.maintenance_player_leaves": true, "chat_relay.both_player_leaves": true,
};
const move = "**`Ada`** moved from Instance 1 to Instance 2 · 5 online";

const it = base.extend("setup", ({start, bot}) => async (settings = {}, second = chat) => {
	const close = vi.spyOn(DiscordBot.prototype, "close").mockResolvedValue();
	const {send} = bot;
	const cluster = await start(settings, {instances: [
		{id: 1, settings: {"instance.assigned_host": 7}}, {id: 2, settings: {"chat_relay.channel_id": second}},
	]});
	let seq = 0;
	const post = (id: number, kind: ChatKind, options: Partial<Actor> = {}, display?: string) => {
		seq += 1;
		const actor = {id: String(seq), name: "Ada", delayed: false, ...options};
		// Different host clocks deliberately run backwards during a move.
		const when = id === 1 ? "2026-12-21T01:02:03Z" : "2026-01-01T02:03:04Z";
		return cluster.call(new ChatEvent("Untrusted name", when, kind, kind, undefined, undefined,
			undefined, {player: display ?? actor.name, online: kind === "JOIN" ? 5 : 0}, actor), fromInstance(id));
	};
	const lines = () => send.mock.calls.map(([channel, text]) => [channel, text]);
	return {...cluster, post, send, close, lines};
});

describe("detect moves from actor events without using rosters or cross-host time", () => {
	it.for(["JOIN", "LEAVE"] as const)("retains {action} for an unmatched buffered %s", async (kind, {setup}) => {
		const {call, lines} = await setup({[TEMPLATES[kind].field]: "Custom {user} {action}"});
		const action = kind === "JOIN" ? "joined the game" : "left the game";
		await call(new ChatEvent("Hub", "2026-12-21T01:02:03Z", "fallback", kind, undefined, undefined, undefined,
			{player: "Ada", online: 2, action}, {id: "1", name: "Ada", delayed: false}), fromInstance(1));
		expect(lines()).toEqual([]);
		await vi.advanceTimersByTimeAsync(5000);
		expect(lines()).toEqual([[chat, `Custom Ada ${action}`]]);
	});

	it("matches original player names even when two displays look the same", async ({setup}) => {
		const {post, lines} = await setup();
		const name = "Ada  Test";
		await post(1, "LEAVE", {name}, "Ada Test");
		await post(2, "JOIN", {name: "Ada Test"});
		expect(lines()).toEqual([]);
		await post(2, "JOIN", {name}, "Ada Test");
		expect(lines()).toEqual([[chat, move.replace("Ada", "Ada Test")]]);
		await vi.advanceTimersByTimeAsync(5000);
		expect(lines()).toEqual([[chat, move.replace("Ada", "Ada Test")], [chat, "JOIN"]]);
	});

	it.for([
		[false, undefined, 4999], [false, "switching_servers", 29999], [true, undefined, 1999],
	] as const)("pairs before the cutoff (arrival first %s, reason %s)", async (
		[reverse, reasonCode, wait], {setup},
	) => {
		const {post, lines} = await setup();
		const leave = () => post(1, "LEAVE", {reasonCode});
		const join = () => post(2, "JOIN");
		await (reverse ? join() : leave());
		await vi.advanceTimersByTimeAsync(wait);
		expect(lines()).toEqual([]);
		await (reverse ? leave() : join());
		await vi.advanceTimersByTimeAsync(30000);
		expect(lines()).toEqual([[chat, move]]);
	});

	it.for([
		["JOIN", undefined, 2000], ["LEAVE", "reconnect", 5000], ["LEAVE", "switching_servers", 30000],
	] as const)("expires %s after %s at %i ms", async ([kind, reasonCode, wait], {setup}) => {
		const {post, lines} = await setup();
		await post(1, kind, {reasonCode});
		await vi.advanceTimersByTimeAsync(wait);
		expect(lines()).toEqual([[chat, kind]]);
		const next = kind === "JOIN" ? "LEAVE" : "JOIN";
		await post(2, next);
		await vi.advanceTimersByTimeAsync(5000);
		expect(lines()).toEqual([[chat, kind], [chat, next]]);
	});

	it("keeps a short visit separate and uses the destination snapshot on a quick return", async ({setup}) => {
		const {post, lines} = await setup({
			"chat_relay.template_player_reconnects": "{user} back on {to_instance} · {online}",
		});
		await post(2, "JOIN");
		await post(2, "LEAVE");
		await post(2, "JOIN");
		expect(lines()).toEqual([[chat, "JOIN"], [chat, "Ada back on Instance 2 · 5"]]);
	});

	it("keeps controller order and exact names and ignores replayed IDs before and after pairing", async ({setup}) => {
		const {post, lines} = await setup({
			"chat_relay.template_player_transfers": "{from_instance} → {to_instance} ({online}) {utctime:T}",
		});
		await post(1, "LEAVE", {id: "same"});
		await post(1, "LEAVE", {id: "same"});
		await post(2, "JOIN", {name: "ada"});
		await post(2, "JOIN", {id: "same"});
		await post(1, "LEAVE", {id: "same"});
		await post(2, "JOIN", {id: "same"});
		await vi.advanceTimersByTimeAsync(30000);
		expect(lines()).toEqual([[chat, "Instance 1 → Instance 2 (5) 02:03:04"], [chat, "JOIN"]]);
	});

	it("orders identified follow-ups per player while unrelated traffic can pass", async ({setup}) => {
		const {post, lines, send} = await setup();
		const gate = Promise.withResolvers<{sent: number}>();
		send.mockReturnValueOnce(gate.promise);
		await post(1, "JOIN");
		const pending = post(1, "CHAT");
		await post(1, "DEATH", {name: "Bob"});
		expect(lines()).toEqual([[chat, "JOIN"], [chat, "DEATH"]]);
		gate.resolve({sent: 1});
		await pending;
		expect(lines().at(-1)).toEqual([chat, "CHAT"]);
	});

	it.for([{delayed: true}, {reasonCode: "banned"}, {reasonCode: "shutdown"}])(
		"excludes known non-transfer messages %j", async (options, {setup}) => {
			const {post, lines} = await setup();
			await post(1, "LEAVE", options);
			expect(lines()).toEqual([[chat, "LEAVE"]]);
			await post(2, "JOIN");
			await vi.advanceTimersByTimeAsync(2000);
			expect(lines()).toEqual([[chat, "LEAVE"], [chat, "JOIN"]]);
		},
	);

	it("flushes on disconnect and bypasses pairing for frames replayed on resume", async ({setup}) => {
		const {post, hooks, lines} = await setup({"chat_relay.notify_host_connections": false});
		await post(1, "LEAVE");
		await hooks.hostConnectionEvent.invoke({id: 7}, "drop");
		await hooks.hostConnectionEvent.invoke({id: 7}, "resume");
		await post(1, "JOIN");
		expect(lines()).toEqual([[chat, "LEAVE"], [chat, "JOIN"]]);
	});

	it("posts a held departure at once when transfer detection is turned off, then holds nothing", async ({setup}) => {
		const {post, lines, controller} = await setup();
		await post(1, "LEAVE");
		expect(lines()).toEqual([]);
		controller.config.set("chat_relay.detect_transfers", false);
		// The next join would release the departure too.
		await vi.advanceTimersByTimeAsync(0);
		expect(lines()).toEqual([[chat, "LEAVE"]]);
		await post(2, "JOIN");
		expect(lines()).toEqual([[chat, "LEAVE"], [chat, "JOIN"]]);
		await vi.advanceTimersByTimeAsync(30000);
		expect(lines()).toHaveLength(2);
	});

	it("combines only at the intersection of authorized destinations", async ({setup}) => {
		const {post, lines} = await setup(both, other);
		await post(1, "LEAVE");
		await post(2, "JOIN");
		await vi.advanceTimersByTimeAsync(0);
		// Channels do not wait for each other.
		expect(lines().sort()).toEqual([[chat, "LEAVE"], [other, "JOIN"], [maintenance, move]]);
	});

	it("rechecks both routes after the first post, before naming the other instance", async ({setup}) => {
		const {post, lines, controller, send} = await setup(both, other);
		send.mockImplementationOnce(async () => {
			controller.config.set("chat_relay.notify_player_leaves", false);
			return {sent: 1};
		});
		await post(1, "LEAVE");
		await post(2, "JOIN");
		await vi.advanceTimersByTimeAsync(0);
		expect(lines().sort()).toEqual([[chat, "LEAVE"], [other, "JOIN"], [maintenance, "JOIN"]]);
	});

	it("does not share either name through a maintenance channel on another server", async ({setup}) => {
		const {post, lines, controller, hooks, records} = await setup(both, other);
		const inspect = vi.fn(async (id: string) => ({
			label: "chat", problems: [],
			place: {
				guildId: id === maintenance ? "elsewhere" : guild,
				guildName: "Test", channelName: "chat", guildIcon: null,
			},
		}));
		vi.mocked(DiscordBot.prototype.inspector).mockReturnValue(inspect);
		controller.config.set("chat_relay.default_server_id", guild);
		await hooks.instanceConfigFieldChanged.invoke(records[0], "chat_relay.channel_id", chat, null);
		await post(1, "LEAVE");
		await post(2, "JOIN");
		expect(lines()).toEqual([[chat, "LEAVE"], [other, "JOIN"]]);
	});

	it("never reroutes a held event or exposes its source after a route edit", async ({setup}) => {
		const {post, lines, controller} = await setup({}, chat);
		await post(1, "LEAVE");
		controller.config.set("chat_relay.default_channel_id", other);
		await post(2, "JOIN");
		expect(lines()).toEqual([[chat, "JOIN"]]);
	});

	it.for([
		["JOIN", "chat_relay.notify_player_joins"],
		["CHAT", "chat_relay.factorio_to_discord"],
		["ACHIEVEMENT", "chat_relay.notify_achievements"],
	] as const)("never sends a delayed %s to a route disabled at receipt", async ([kind, field], {setup}) => {
		const {post, lines, controller, send} = await setup({[field]: false});
		const gate = Promise.withResolvers<{sent: number}>();
		send.mockReturnValueOnce(gate.promise);
		await post(1, "LEAVE");
		const pending = post(2, kind, {delayed: true});
		await vi.advanceTimersByTimeAsync(0);
		controller.config.set(field, true);
		gate.resolve({sent: 1});
		await pending;
		expect(lines()).toEqual([[chat, "LEAVE"]]);
	});

	it("guards both halves until Discord sends and keeps one-sided alerts ordinary", async ({setup}) => {
		const {post, lines, controller, send} = await setup();
		await post(1, "LEAVE");
		await post(2, "JOIN");
		const current = send.mock.calls[0][3]!;
		expect(current()).toBe(true);
		controller.config.set("chat_relay.notify_player_leaves", false);
		expect(current()).toBe(false);
		await post(1, "LEAVE");
		await post(2, "JOIN");
		expect(lines()).toEqual([[chat, move], [chat, "JOIN"]]);
	});

	it("sends pending originals before the bot closes and rejects intake after shutdown", async ({setup}) => {
		const {post, lines, stop, send, close} = await setup();
		await post(1, "LEAVE");
		await stop();
		await post(2, "JOIN");
		await vi.advanceTimersByTimeAsync(30000);
		expect(lines()).toEqual([[chat, "LEAVE"]]);
		expect(send).toHaveBeenCalledBefore(close);
	});

	it("accepts no new chat while finishing the last departure at shutdown", async ({setup}) => {
		const {post, lines, stop, send, close} = await setup();
		const pending = Promise.withResolvers<{sent: number}>();
		send.mockReturnValueOnce(pending.promise);
		await post(1, "LEAVE");
		const stopping = stop();
		await vi.advanceTimersByTimeAsync(0);
		expect(close).not.toHaveBeenCalled();
		await post(2, "CHAT", {name: "Bob"});
		pending.resolve({sent: 1});
		await stopping;
		expect(lines()).toEqual([[chat, "LEAVE"]]);
		expect(close).toHaveBeenCalledOnce();
	});

	it("bounds the drain and invalidates outstanding callbacks on timeout", async ({setup}) => {
		const {post, stop, send, close} = await setup();
		const gate = Promise.withResolvers<{sent: number}>();
		send.mockReturnValueOnce(gate.promise);
		await post(1, "LEAVE");
		const stopping = stop();
		await vi.advanceTimersByTimeAsync(3000);
		await stopping;
		expect(close).toHaveBeenCalledOnce();
		expect(send.mock.calls[0][3]!()).toBe(false);
		gate.resolve({sent: 1});
	});

	it.for([true, false])("lets a player's chat pass a slow earlier message (detection: %s)", async (on, {setup}) => {
		const {post, lines, send} = await setup({"chat_relay.detect_transfers": on});
		send.mockReturnValueOnce(new Promise(() => {}));
		void post(1, "CHAT");
		void post(1, "DEATH");
		await vi.advanceTimersByTimeAsync(0);
		expect(lines()).toEqual([[chat, "CHAT"], [chat, "DEATH"]]);
		void post(1, "LEAVE");
		await vi.advanceTimersByTimeAsync(5000);
		expect(lines().at(-1)).toEqual([chat, "LEAVE"]);
	});

	it("announces every player of a group that moves together", async ({setup}) => {
		const {post, lines} = await setup();
		const names = ["Ada", "Bob", "Cy", "Di"];
		await Promise.all(names.map(name => post(1, "LEAVE", {name, reasonCode: "switching_servers"})));
		await Promise.all(names.map(name => post(2, "JOIN", {name})));
		await vi.advanceTimersByTimeAsync(30000);
		expect(lines()).toEqual(names.map(name => [chat, move.replace("Ada", name)]));
	});

	it.for([true, false])("says once why a maintenance channel gets no joins (detection: %s)", async (on, {setup}) => {
		const warned = (logger: {warn: unknown}) => vi.mocked(logger.warn as (text: string) => void).mock.calls
			.filter(([text]) => text.includes("Skipping maintenance notices for Instance 1"));
		const unset = await setup({...both, "chat_relay.default_maintenance_channel_id": null,
			"chat_relay.both_player_joins": false, "chat_relay.detect_transfers": on});
		for (const name of ["Ada", "Bob"]) { await unset.post(1, "JOIN", {name}); }
		await vi.advanceTimersByTimeAsync(2000);
		expect(unset.lines()).toEqual([]);
		expect(warned(unset.logger)).toHaveLength(1);

		const wrong = await setup({...both, "chat_relay.detect_transfers": on});
		vi.mocked(DiscordBot.prototype.inspector).mockReturnValue(async (id: string) => ({
			label: "chat", problems: [], place: {
				guildId: id === maintenance ? "elsewhere" : guild,
				guildName: "Test", channelName: "chat", guildIcon: null,
			},
		}));
		wrong.controller.config.set("chat_relay.default_server_id", guild);
		wrong.controller.config.set("chat_relay.default_channel_id", other);
		await wrong.post(1, "JOIN");
		await vi.advanceTimersByTimeAsync(2000);
		expect(wrong.lines()).toEqual([[other, "JOIN"]]);
		expect(warned(wrong.logger)).toHaveLength(1);
	});

	it("posts a held departure before the crash or lost host that released it", async ({setup}) => {
		const {post, lines, hooks, records} = await setup({
			"chat_relay.notify_instance_status": true, "chat_relay.notify_host_connections": true,
		});
		await post(1, "LEAVE");
		Object.assign(records[0], {status: "stopped"});
		await hooks.instanceStatusChanged.invoke(records[0], "running");
		await vi.advanceTimersByTimeAsync(0);
		expect(lines().map(([, text]) => text)).toEqual(["LEAVE", expect.stringContaining("STOPPED")]);
	});

	it.for([["no", null], ["the regular", chat]])("keeps that order with %s maintenance channel", async (
		[_, id], {setup},
	) => {
		const {post, lines, hooks, records} = await setup({
			...both, "chat_relay.default_maintenance_channel_id": id,
			"chat_relay.notify_instance_status": true, "chat_relay.maintenance_instance_status": false,
		});
		await post(1, "LEAVE");
		Object.assign(records[0], {status: "stopped"});
		await hooks.instanceStatusChanged.invoke(records[0], "running");
		await vi.advanceTimersByTimeAsync(0);
		expect(lines().map(([, text]) => text)).toEqual(["LEAVE", expect.stringContaining("STOPPED")]);
	});

	it.for([
		["chat_relay.default_maintenance_channel_id", maintenance], ["chat_relay.maintenance_player_joins", false],
	] as const)("does not warn when %s was fixed while a join was held", async ([field, value], {setup}) => {
		const {post, controller, logger, lines} = await setup({
			...both, "chat_relay.default_maintenance_channel_id": null,
		});
		await post(1, "JOIN");
		controller.config.set(field, value);
		await vi.advanceTimersByTimeAsync(2000);
		expect(lines()).toEqual([[chat, "JOIN"]]);
		expect(vi.mocked(logger.warn).mock.calls.flat().join()).not.toContain("Skipping maintenance notices");
	});

	it("logs why a player's event could not be posted", async ({setup}) => {
		const {post, send, logger} = await setup();
		send.mockRejectedValueOnce(new Error("very specific"));
		await post(1, "LEAVE");
		await vi.advanceTimersByTimeAsync(5000);
		expect(vi.mocked(logger.warn).mock.calls.flat().join()).toContain("very specific");
	});

	it("does not hold up one channel for a stuck send in another", async ({setup}) => {
		const {post, lines, send} = await setup({}, other);
		send.mockReturnValueOnce(new Promise(() => {}));
		await post(1, "LEAVE");
		void post(2, "JOIN");
		await vi.advanceTimersByTimeAsync(0);
		expect(lines()).toEqual([[chat, "LEAVE"], [other, "JOIN"]]);
	});

	it.for([
		["LEAVE", {delayed: true}], ["LEAVE", {delayed: true, name: "Bob"}], ["LEAVE", {reasonCode: "banned"}],
	] as const)("keeps a burst in order: chat, then %s %j", async ([kind, options], {setup}) => {
		const {post, lines} = await setup();
		// The controller handles every frame of a burst before anything that waits.
		await Promise.all([post(1, "CHAT", {delayed: "delayed" in options}), post(1, kind, options)]);
		expect(lines()).toEqual([[chat, "CHAT"], [chat, kind]]);
	});

	it("keeps a chat before the crash that follows it, and a departure before its lost host", async ({setup}) => {
		const {post, lines, hooks, records} = await setup({
			"chat_relay.notify_instance_status": true, "chat_relay.notify_host_connections": true,
		});
		void post(1, "CHAT");
		Object.assign(records[0], {status: "stopped"});
		void hooks.instanceStatusChanged.invoke(records[0], "running");
		await vi.advanceTimersByTimeAsync(0);
		Object.assign(records[0], {status: "running"});
		await post(1, "LEAVE");
		await hooks.hostConnectionEvent.invoke({id: 7}, "close");
		await vi.advanceTimersByTimeAsync(0);
		expect(lines().map(([, text]) => text)).toEqual([
			"CHAT", expect.stringContaining("STOPPED"), "LEAVE", expect.stringContaining("DISCONNECTED"),
		]);
	});
});
