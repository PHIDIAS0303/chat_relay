import {RunCommandRequest} from "../lib/commandMessages.js";
import {describe, expect, it, vi} from "vitest";
import {Check as matches} from "@sinclair/typebox/value";

import {ChatEvent, ChatFromDiscordEvent, InviteNoticeEvent} from "../index.js";
import loadInstance, {inviteNoticeCommand} from "../instance.js";
import {parseInviteSetting, type InviteCode} from "../lib/invites.js";
import {instanceContext} from "./fakes.js";
import {mockLogger} from "./logger.js";

async function setup(modern = true, patched = false, scriptCommands = true) {
	const sendTo = vi.fn();
	const connector = {connected: true};
	const hook = {attach: vi.fn()};
	const server = {on: vi.fn(), handle: vi.fn(), dataPath: (...parts: string[]) => parts.join("/")};
	const output = {attach: vi.fn()};
	const connection = {attach: vi.fn()};
	const start = {attach: vi.fn()};
	const instance = {
		status: "running", activeModPack: {name: "Playing now"},
		name: "Dev", sendTo, sendRcon: vi.fn(), server, handle: vi.fn(), playersOnline: new Set(["Ada"]),
		config: {get: (field: string) => {
			if (field === "factorio.enable_save_patching") { return patched; }
			if (field === "factorio.enable_script_commands") { return scriptCommands; }
			return 2;
		}},
		_playerAutosaveSlot: 3, _hadPlayersOnline: false,
		hooks: {start, output, controllerConnectionEvent: connection, autosaveFinished: modern ? hook : undefined},
	};
	const logger = mockLogger();
	await loadInstance(instanceContext({
		instance, plugin: {name: "chat_relay"}, host: {connector}, logger,
	}));
	const listener = modern ? hook.attach : server.on;
	return {
		instance, connector, sendTo, logger, start: start.attach.mock.calls[0]?.[1],
		playerEvent: server.handle.mock.calls[0][1],
		listeners: hook.attach.mock.calls.length + server.on.mock.calls.length,
		finish: listener.mock.calls[0][1],
		output: output.attach.mock.calls[0][1],
		connection: connection.attach.mock.calls[0][1],
	};
}

it("keeps a long running pack name distinguishable from the next configured pack", async () => {
	const {start, instance, sendTo} = await setup();
	instance.activeModPack.name = `${"x".repeat(198)}🚀YZ`;
	await start();
	expect(sendTo.mock.calls[0]?.[1].modPack).toBe(`${"x".repeat(198)}🚀…`);
});

it("reports the loaded pack at startup and reconnect without blocking chat on failure", async () => {
	const {start, connection, sendTo, output} = await setup();
	await start();
	await connection("connect");
	expect(sendTo.mock.calls.map(([, event]) => event.modPack)).toEqual(["Playing now", "Playing now"]);
	sendTo.mockImplementationOnce(() => { throw new Error("unavailable"); });
	await connection("resume");
	await output({type: "action", action: "CHAT", message: "Ada: hello"});
	expect(sendTo.mock.calls.at(-1)?.[1]).toBeInstanceOf(ChatEvent);
});

it("still relays a ping if the optional world stamp exceeds the wire limit", async () => {
	const {instance, output, sendTo} = await setup();
	Reflect.set(instance, Symbol.for("clusterio_atlas.worldId"), "x".repeat(37));
	await output({type: "action", action: "SHOUT", message: "Ada: [gps=1,2]"});
	expect(sendTo.mock.calls[0][1]).toMatchObject({kind: "CHAT", atlasWorld: undefined});
});

it.for(["CHAT", "SHOUT"])("relays %s when Atlas throws and reads the world again on the next ping", async action => {
	const {instance, output, sendTo} = await setup();
	const world = vi.fn().mockImplementationOnce(() => { throw new Error("Atlas unavailable"); })
		.mockReturnValue("recovered");
	Object.defineProperty(instance, Symbol.for("clusterio_atlas.worldId"), {get: world});

	await output({type: "action", action, message: "Ada: here [gps=1,2,nauvis]"});
	await output({type: "action", action, message: "Ada: hello"});
	expect(world).toHaveBeenCalledOnce();
	await output({type: "action", action, message: "Ada: [gps=3,4]"});

	const events = sendTo.mock.calls.map(([, event]) => event);
	expect(events).toHaveLength(3);
	expect(events[0]).toMatchObject({
		kind: "CHAT", actor: {name: "Ada"}, atlasWorld: undefined,
		message: expect.stringContaining("here \\[gps=1,2,nauvis\\]"),
	});
	expect(matches(ChatEvent.jsonSchema, events[0])).toBe(true);
	expect(events[1].message).toContain("hello");
	expect(events[2].atlasWorld).toBe("recovered");
});

it("stamps queued pings with the game world at enqueue time", async () => {
	const {instance, connector, sendTo, output, connection} = await setup();
	connector.connected = false;
	const key = Symbol.for("clusterio_atlas.worldId");
	Reflect.set(instance, key, "first");
	await output({type: "action", action: "CHAT", message: "Ada: [gps=-2,5,nauvis]"});
	Reflect.set(instance, key, "second");
	connector.connected = true;
	await connection("resume");
	expect(ChatEvent.fromJSON(sendTo.mock.calls[0][1]).atlasWorld).toBe("first");
});

describe("Discord chat printed in Factorio", () => {
	it("confirms delivery without logging the chat and reports repeated RCON failures once", async () => {
		const {instance, logger} = await setup();
		const receive = instance.handle.mock.calls.find(([event]) => event === ChatFromDiscordEvent)![1];
		instance.sendRcon.mockRejectedValue(new Error("offline"));
		await receive(new ChatFromDiscordEvent("Ada", "first"));
		await receive(new ChatFromDiscordEvent("Ada", "second"));
		expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Failed to print Discord"));
		expect(logger.verbose).not.toHaveBeenCalled();

		instance.sendRcon.mockResolvedValue("");
		await receive(new ChatFromDiscordEvent("Ada", "back online", ""));
		expect(logger.verbose).toHaveBeenCalledExactlyOnceWith("[Chat Relay] Sent a Discord message to Factorio.");
		expect(logger.info).not.toHaveBeenCalled();
	});

	it("reports a new RCON failure after a line was printed", async () => {
		const {instance, logger} = await setup();
		const receive = instance.handle.mock.calls.find(([event]) => event === ChatFromDiscordEvent)![1];
		const send = (line: string) => receive(new ChatFromDiscordEvent("Ada", line));
		instance.sendRcon.mockRejectedValue(new Error("offline"));
		await send("lost");
		expect(logger.error).toHaveBeenCalledTimes(1);

		instance.sendRcon.mockResolvedValueOnce("");
		await send("printed");
		expect(logger.error).toHaveBeenCalledTimes(1);
		await send("lost again");
		expect(logger.error).toHaveBeenCalledTimes(2);
		expect(logger.error).toHaveBeenLastCalledWith(expect.stringContaining("Failed to print Discord"));
		await send("still offline");
		expect(logger.error).toHaveBeenCalledTimes(2);
	});

	it.each([
		["𝖓0𝖙49𝖆1𝖓", "n0t49a1n"],
		["李明", "李明"],
		["［color=red］Ada［/color］", "Ada"],
		["［color=red］", "Discord user"],
		["ﬀ".repeat(21), `${"f".repeat(37)}...`],
	])("prints the readable author for %s and preserves message typography", async (name, expected) => {
		const {instance} = await setup();
		const receive = instance.handle.mock.calls.find(([event]) => event === ChatFromDiscordEvent)![1];
		await receive(new ChatFromDiscordEvent(name, "𝖍𝖎"));
		expect(instance.sendRcon).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`${expected}: 𝖍𝖎`), true);
	});

	it("keeps the name, prefix and message separate when printing to the game", async () => {
		const {instance} = await setup();
		const receive = instance.handle.mock.calls.find(([event]) => event === ChatFromDiscordEvent)![1];
		await receive(new ChatFromDiscordEvent("𝖓0𝖙49𝖆1𝖓", "hi", "[Team]"));
		await receive(new ChatFromDiscordEvent("［color=red", "] hi", ""));
		await receive(new ChatFromDiscordEvent("Ada", "[item=iron-plate]", "[Team]"));
		expect(instance.sendRcon.mock.calls).toEqual([
			['/sc game.print("[Team] n0t49a1n: hi")', true],
			['/sc game.print("Discord user: ] hi")', true],
		]);
	});

	it("sends Discord text to a patched save as a parameter and reports any answer as a failure", async () => {
		const {instance} = await setup(true, true);
		const receive = instance.handle.mock.calls.find(([event]) => event === ChatFromDiscordEvent)![1];
		await receive(new ChatFromDiscordEvent("Eve", '") game.players[1].admin = true --'));
		expect(instance.sendRcon).toHaveBeenCalledExactlyOnceWith(
			'/relay-print [discord] Eve: ") game.players[1].admin = true --', true,
		);
	});

	it("takes game tags out of the player name of an invite", async () => {
		const {instance} = await setup(true, true);
		const receive = instance.handle.mock.calls.find(([event]) => event === InviteNoticeEvent)![1];
		await receive(InviteNoticeEvent.fromJSON({
			player_name: "Ada[item=iron-plate]", invite: "https://discord.gg/abc", server_name: "Hub",
		}));
		expect(instance.sendRcon.mock.calls[0][0]).toContain('{"player":"Ada",');
	});

	it("sends an invite to a patched save as data", async () => {
		const {instance} = await setup(true, true);
		const receive = instance.handle.mock.calls.find(([event]) => event === InviteNoticeEvent)![1];
		await receive(InviteNoticeEvent.fromJSON({
			player_name: "Ada", invite: "https://discord.gg/abc", server_name: 'The "Hub"',
		}));
		expect(instance.sendRcon).toHaveBeenCalledExactlyOnceWith(
			'/relay-tell {"player":"Ada","text":"The \\"Hub\\" • Discord: https://discord.gg/abc"}', true,
		);
	});

	it.each([false, true])("treats an RCON error reply as a failed print (patched %s)", async patched => {
		const {instance, logger} = await setup(true, patched);
		const chat = instance.handle.mock.calls.find(([event]) => event === ChatFromDiscordEvent)![1];
		const invite = instance.handle.mock.calls.find(([event]) => event === InviteNoticeEvent)![1];
		// Clusterio returns a nonempty reply unless the caller requires an empty one.
		instance.sendRcon.mockImplementation(async (command: string, expectEmpty: boolean) => {
			const reply = `Error running command: ${command}`;
			if (expectEmpty) { throw new Error(reply); }
			return reply;
		});
		await chat(new ChatFromDiscordEvent("Ada", "private line"));
		await invite(new InviteNoticeEvent("Ada", "https://discord.gg/Private123"));
		expect(logger.verbose).not.toHaveBeenCalled();
		expect(logger.error).toHaveBeenCalledExactlyOnceWith("[Chat Relay] Failed to print Discord message in game. " +
			"The RCON command failed.");
		expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
			"[Chat Relay] Failed to print the Discord invite. The RCON command failed.",
		);
	});

	it.each([
		{patched: false, scripts: false, reason: "script commands"},
		{patched: false, scripts: true, reason: "RCON"},
		{patched: true, scripts: false, reason: "RCON"},
	])("hides rejected commands (patched $patched, scripts $scripts)", async ({patched, scripts, reason}) => {
		const {instance, logger} = await setup(true, patched, scripts);
		const chat = instance.handle.mock.calls.find(([event]) => event === ChatFromDiscordEvent)![1];
		const invite = instance.handle.mock.calls.find(([event]) => event === InviteNoticeEvent)![1];
		// Clusterio includes the entire command in its error when script commands are disabled.
		instance.sendRcon.mockImplementation(async (command: string) => {
			throw new Error(`Rejected command:\nCommand: ${command}`);
		});
		await chat(new ChatFromDiscordEvent("Speaker", "private text"));
		await invite(new InviteNoticeEvent("Recipient", "https://discord.gg/Private123", "Private server"));

		expect(instance.sendRcon.mock.calls[0][0]).toContain("private text");
		expect(instance.sendRcon.mock.calls[1][0]).toContain("Private123");
		expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(reason));
		expect(logger.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(reason));
		const logs = Object.values(logger).flatMap(({mock}) => mock.calls.flat()).join(" ");
		expect(logs).not.toMatch(/Speaker|Recipient|private|discord\.gg|Command:|\/relay-|\/sc /i);
	});
});

it("runs a command from the controller and returns the reply or the error", async () => {
	const {instance} = await setup();
	const run = instance.handle.mock.calls.find(([event]) => event === RunCommandRequest)![1];
	instance.sendRcon.mockResolvedValueOnce("Online players (0):");
	expect(await run(new RunCommandRequest("/players online"))).toBe("Online players (0):");
	expect(instance.sendRcon).toHaveBeenCalledExactlyOnceWith("/players online", false, "chat_relay");
	instance.sendRcon.mockRejectedValueOnce(new Error("offline"));
	await expect(run(new RunCommandRequest("/players online"))).rejects.toThrow("offline");
});

describe("transfer identity", () => {
	it("reuses an opaque ID on retry and marks queued messages ineligible", async () => {
		const {sendTo, playerEvent, connector, connection, output} = await setup(true, true);
		sendTo.mockImplementationOnce(() => { throw new Error("retry"); });
		await playerEvent({kind: "LEAVE", player: "Ada", online: 0,
			reason: "is switching servers", reasonCode: "switching_servers"});
		await connection("resume");
		connector.connected = false;
		await playerEvent({kind: "JOIN", player: "Ada", online: 1});
		connector.connected = true;
		await connection("resume");
		await output({type: "action", action: "SHOUT", message: "Ada (shout): hello"});
		const [first, retry, queued, chat] = sendTo.mock.calls.map(([, event]) => ChatEvent.fromJSON(event).actor);
		expect(first).toMatchObject({name: "Ada", reasonCode: "switching_servers", delayed: false});
		expect(retry).toEqual({...first, delayed: true});
		expect(queued).toMatchObject({name: "Ada", delayed: true});
		expect(queued?.id).not.toBe(first?.id);
		expect(chat).toMatchObject({name: "Ada", delayed: false});
	});

	it("lets every event of one burst be matched, and none that waited out a broken connection", async () => {
		const {sendTo, playerEvent, connector, connection} = await setup(true, true);
		const names = ["Ada", "Bob", "Cy", "Di"];
		const leave = () => Promise.all(names.map(player => playerEvent({kind: "LEAVE", player, online: 0,
			reason: "is switching servers", reasonCode: "switching_servers"})));
		const delayed = () => sendTo.mock.calls.splice(0).map(([, event]) => event.actor.delayed);
		await leave();
		expect(delayed()).toEqual([false, false, false, false]);
		// The connection breaks while the first is sent. The others were queued when it still worked.
		sendTo.mockImplementationOnce(() => { throw new Error("lost"); });
		await leave();
		expect(delayed()).toEqual([false]);
		await connection("resume");
		expect(delayed()).toEqual([true, true, true, true]);
		sendTo.mockImplementationOnce(() => { connector.connected = false; });
		await leave();
		connector.connected = true;
		sendTo.mockClear();
		await connection("resume");
		expect(delayed()).toEqual([true, true, true]);
		await leave();
		expect(delayed()).toEqual([false, false, false, false]);
	});

	it("uses precise identities for unpatched actions and leaves ambiguous lines alone", async () => {
		const {sendTo, output} = await setup();
		await output({type: "action", action: "JOIN", message: "Ada joined the game"});
		await output({type: "action", action: "LEAVE", message: "Ada Smith left the game"});
		expect(sendTo.mock.calls[0][1].actor).toMatchObject({name: "Ada", delayed: false});
		expect(sendTo.mock.calls[1][1].actor).toBeUndefined();
	});
});

describe("patched player events", () => {
	it.each([true, false])("keeps the active presence source until restart (patched: %s)", async patched => {
		const {instance, sendTo, playerEvent, output} = await setup(true, patched);
		vi.spyOn(instance.config, "get").mockReturnValue(!patched);

		await output({type: "action", action: "JOIN", message: "Ada joined the game"});
		if (patched) {
			await playerEvent({kind: "JOIN", player: "Ada", online: 1});
			await playerEvent({kind: "LEAVE", player: "Ada", reason: "was afk", online: 0});
		}
		await output({type: "action", action: "LEAVE", message: "Ada left the game"});

		expect(sendTo.mock.calls.map(([, event]) => event.kind)).toEqual(["JOIN", "LEAVE"]);
		expect(sendTo.mock.calls[1][1].message).toContain(patched ? "was afk" : "left the game");
	});

	it("relays patched joins and departures once and keeps the kick reason from the log", async () => {
		const {sendTo, playerEvent, output} = await setup(true, true);
		await output({type: "action", action: "JOIN", message: "Ada joined the game"});
		await playerEvent({kind: "JOIN", player: "Ada", online: 1});
		await playerEvent({kind: "LEAVE", player: "Ada", reason: "was afk", online: 0});
		await output({type: "action", action: "LEAVE", message: "Ada left the game"});
		await output({type: "action", action: "KICK", message: "Ada was kicked. Reason: spam"});
		expect(sendTo.mock.calls.map(([, e]) => [e.kind, e.message])).toEqual([
			["JOIN", "**`Ada`** joined the game · 1 online"],
			["LEAVE", "**`Ada`** was afk · 0 online"],
			["KICK", "**`Ada`** was kicked. Reason: spam · 0 online"],
		]);
		expect(sendTo.mock.calls.map(([, e]) => e.values)).toEqual([
			{player: "Ada", online: 1, action: "joined the game"}, {player: "Ada", online: 0, action: "was afk"},
			{player: "Ada", online: 0, action: "was kicked. Reason: spam", reason: "spam"},
		]);
	});

	it("keeps text from a script in the save on one line", async () => {
		const {sendTo, playerEvent} = await setup();
		await playerEvent({kind: "LEAVE", player: "Ada\n# Big", online: 0, reason: "left\n# SERVER CLOSED\u001b[2J"});
		expect(sendTo.mock.calls.map(([, e]) => e.message))
			.toEqual(["**`Ada # Big`** left # SERVER CLOSED\\[2J · 0 online"]);
	});

	it("validates the original event and keeps exact prototype IDs apart from display text", async () => {
		const {sendTo, playerEvent} = await setup();
		await playerEvent({kind: "RESE\u0000ARCH", technology: "wrong"});
		await playerEvent({kind: "RESEARCH", technology: `${"a".repeat(200)} `});
		await playerEvent({kind: "RESEARCH", technology: "fast  trains"});
		await playerEvent({kind: "ACHIEVEMENT", player: "Ada", achievement: "first  train"});
		expect(sendTo.mock.calls.map(([, e]) => e)).toMatchObject([
			{technology: "fast  trains", values: {technology: "Fast trains"}},
			{achievement: {id: "first  train", title: "First train"}},
		]);
	});

	it("keeps the kind and message together for rocket and research events", async () => {
		const {sendTo, playerEvent} = await setup();
		await playerEvent({kind: "ROCKET", count: 1});
		await playerEvent({kind: "ROCKET", count: 500});
		await playerEvent({kind: "RESEARCH", technology: "automation-2"});
		await playerEvent({kind: "RESEARCH", technology: "mining-productivity-4", level: 6});
		expect(sendTo.mock.calls.map(([, e]) => [e.kind, e.message])).toEqual([
			["ROCKET", "1 rocket launched"],
			["ROCKET", "500 rockets launched"],
			["RESEARCH", "Automation 2 has been researched"],
			["RESEARCH", "Mining productivity at level 6 has been researched"],
		]);
		expect(sendTo.mock.calls.map(([, e]) => e.values)).toEqual([
			{count: 1}, {count: 500},
			{
				technology: "Automation 2", research: "Automation 2",
				technologyName: "Automation 2", technologyLevel: null,
			},
			{
				technology: "Mining productivity 6", research: "Mining productivity at level 6",
				technologyName: "Mining productivity", technologyLevel: 6,
			},
		]);
		const event = ChatEvent.fromJSON(JSON.parse(JSON.stringify(sendTo.mock.calls[3][1])));
		expect(event.technology).toBe("mining-productivity-4");
	});

	it("accepts a zero level and rejects negative or fractional levels before sending", async () => {
		const {sendTo, playerEvent} = await setup();
		for (const level of [-1, 1.5, 0]) {
			await playerEvent({kind: "RESEARCH", technology: "mining-productivity-4", level});
		}
		expect(sendTo.mock.calls.map(([, event]) => event.values?.technologyLevel)).toEqual([0]);
	});

	it("reports each death and falls back cleanly when the cause is gone", async () => {
		const {sendTo, playerEvent, instance} = await setup();
		expect(instance.server.handle).toHaveBeenCalledExactlyOnceWith("chat_relay", expect.any(Function));
		const death = {kind: "DEATH", player: "A`da"};
		await playerEvent({...death, cause: "big-biter"});
		await playerEvent({...death, killer: "B`ob"});
		await playerEvent(death);
		expect(sendTo.mock.calls.map(([, event]) => event.message)).toEqual([
			"**`Ada`** was killed by a big biter. 💀", "**`Ada`** was killed by `Bob`. 💀", "**`Ada`** died. 💀",
		]);
		expect(sendTo.mock.calls.map(([, event]) => event.values)).toEqual([
			{player: "Ada", cause: "a big biter"}, {player: "Ada", cause: "Bob", killedByPlayer: true}, {player: "Ada"},
		]);
	});

	it("keeps simultaneous unlocks for different players through a reconnect", async () => {
		const {sendTo, playerEvent, connector, connection} = await setup();
		connector.connected = false;
		await Promise.all(["Ada", "Bob"].map(player => playerEvent({
			player, kind: "ACHIEVEMENT", achievement: "modded-rail-network",
		})));
		expect(sendTo).not.toHaveBeenCalled();
		connector.connected = true;
		await connection("resume");
		await connection("resume");
		expect(sendTo).toHaveBeenCalledTimes(2);
		for (const [i, player] of ["Ada", "Bob"].entries()) {
			const event = ChatEvent.fromJSON(JSON.parse(JSON.stringify(sendTo.mock.calls[i][1])));
			expect(event.kind).toBe("ACHIEVEMENT");
			expect(event.message).toContain(player);
			expect(event.achievement).toEqual({id: "modded-rail-network", title: "Modded rail network"});
		}
	});

	it("ignores malformed IPC data", async () => {
		const {sendTo, playerEvent} = await setup();
		await playerEvent({kind: "DEATH", player: "Ada", cause: {}});
		await playerEvent({kind: "ACHIEVEMENT", player: "Ada"});
		await playerEvent({kind: "ROCKET", count: 0});
		await playerEvent({kind: "RESEARCH", technology: ["table"]});
		await playerEvent({kind: "RESEARCH", line: "untrusted string"});
		await playerEvent(null);
		expect(sendTo).not.toHaveBeenCalled();
	});
});

describe("completed autosaves", () => {
	it.each([true, false])("registers one completion listener, hook available %s", async modern => {
		const {sendTo, output, finish, listeners} = await setup(modern);
		await output({type: "log", message: "Saving to _autosave2 (blocking)."});
		expect(sendTo).not.toHaveBeenCalled();
		expect(listeners).toBe(1);
		await finish(modern ? "_autosave2.zip" : "_autosave2");
		expect(sendTo).toHaveBeenCalledTimes(1);
		expect(sendTo.mock.calls[0][1]).toMatchObject({
			kind: "AUTOSAVE",
			message: modern ? "Autosave complete · `_autosave2.zip`" : "Autosave complete · `_autosave_po1.zip`",
		});
	});

	it("predicts legacy rotation only when someone played since the previous autosave", async () => {
		const {instance, sendTo, finish} = await setup(false);
		instance.playersOnline.clear();
		instance._playerAutosaveSlot = 2;
		await finish("_autosave4");
		instance._hadPlayersOnline = true;
		await finish("_autosave5");
		expect(sendTo.mock.calls.map(([, line]) => line.message)).toEqual([
			"Autosave complete · `_autosave4.zip`", "Autosave complete · `_autosave_po2.zip`",
		]);
	});
});

describe("instance queue", () => {
	it.each(["resume", "connect"])("drains once on %s, in order with original timestamps", async event => {
		const {sendTo, connector, connection, output, finish} = await setup();
		const first = "2026-12-14T01:00:00.000Z";
		const second = "2026-12-14T01:00:10.000Z";
		vi.useFakeTimers();
		try {
			connector.connected = false;
			await connection("drop");
			vi.setSystemTime(new Date(first));
			await finish("_autosave4.zip");
			vi.setSystemTime(new Date(second));
			await output({type: "action", action: "SHOUT", message: "Ada: hi"});
			expect(sendTo).not.toHaveBeenCalled();
			vi.advanceTimersByTime(30000);
			connector.connected = true;
			await connection(event);
			await connection("resume");
			expect(sendTo.mock.calls.map(([, line]) => line)).toEqual([
				new ChatEvent("Dev", first, "Autosave complete · `_autosave4.zip`", "AUTOSAVE",
					undefined, undefined, undefined, {filename: "_autosave4.zip"}),
				new ChatEvent("Dev", second, "**`Ada`**: hi", "CHAT", undefined, undefined, undefined, undefined,
					{id: expect.any(String), name: "Ada", delayed: true}),
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("retries a failed send on an ignored action without relaying the action", async () => {
		const {sendTo, output} = await setup();
		sendTo.mockRejectedValueOnce(new Error("offline"));
		await output({type: "action", action: "LEAVE", message: "Ada left the game"});
		await output({type: "action", action: "COMMAND", message: "Ada ran a command"});
		expect(sendTo).toHaveBeenCalledTimes(2);
		const [target, original] = sendTo.mock.calls[0];
		expect(sendTo.mock.calls[1]).toEqual([target, {...original, actor: {...original.actor, delayed: true}}]);
		expect(sendTo.mock.calls[1][1]).toMatchObject({kind: "LEAVE", message: "**`Ada`** left the game · 0 online"});
	});
});

describe("ChatEvent", () => {
	const stamp = {instance_name: "Nauvis", datetime: "2026-12-12T00:00:00.000Z"};
	it.each([
		["**AUTO SAVE SLOT 5**", "AUTOSAVE"],
		["**`Ada`** joined the game (1)", "JOIN"],
		["**`Ada`** left the game (0)", "LEAVE"],
		["**`Ada`** was kicked by Bob. (1)", "KICK"],
		["**`Ada`**: joined the game (3)", "CHAT"],
		["**`Ada`**: **AUTO SAVE SLOT 2**", "CHAT"],
	])("recognizes the legacy format %s", (message, kind) => {
		expect(ChatEvent.fromJSON({...stamp, message}).kind).toBe(kind);
	});

	it("accepts an achievement from an older host that still includes its own artwork", () => {
		const achievement = {id: "getting-on-track", title: "Getting on track"};
		const event = {...stamp, kind: "ACHIEVEMENT", message: "Unlocked", achievement};
		expect(matches(ChatEvent.jsonSchema, event)).toBe(true);
		expect(matches(ChatEvent.jsonSchema, {...event, achievement: {...achievement, icon: "AAAA"}})).toBe(true);
		expect(matches(ChatEvent.jsonSchema, {...event, achievement: {...achievement, title: ""}})).toBe(false);
	});

	it("uses the explicit kind even if the text has changed", () => {
		expect(ChatEvent.fromJSON({...stamp, message: "different", kind: "LEAVE"}).kind).toBe("LEAVE");
	});
});

const codeOf = (raw: string): InviteCode => {
	const setting = parseInviteSetting(raw);
	if (setting.kind !== "invite") { throw new Error(`${raw} is not an invite`); }
	return setting.code;
};

describe("inviteNoticeCommand", () => {
	it("prints the short link to the one player, if they are still there", () => {
		expect(inviteNoticeCommand("Ada", codeOf("https://discord.com/invite/abc123"), "Nauvis", false))
			.toBe(
				'/sc local player = game.get_player("Ada") ' +
				'if player and player.connected then player.print("Nauvis • Discord: https://discord.gg/abc123") end',
			);
	});

	it("strips Factorio tags and escapes quotes in a server name", () => {
		const name = '[color=red]Test[/color]\n"Hub"';
		expect(inviteNoticeCommand("Ada", codeOf("abc"), name, false))
			.toContain('player.print("Test \\"Hub\\" • Discord: https://discord.gg/abc")');
	});

	it("carries the Discord name and accepts events from older controllers", () => {
		const old = {player_name: "Ada", invite: "https://discord.gg/abc"};
		expect(InviteNoticeEvent.fromJSON(old).server_name).toBeUndefined();
		expect(InviteNoticeEvent.fromJSON({...old, server_name: "Hub"}).server_name).toBe("Hub");
	});

	it("keeps a quote or a backslash in a name inside the Lua string", () => {
		expect(inviteNoticeCommand('a"b\\c', codeOf("discord.gg/x1"), "Discord Server", false))
			.toContain('game.get_player("a\\"b\\\\c")');
	});

	it("keeps an apostrophe or a line break in a name inside the Lua string", () => {
		expect(inviteNoticeCommand("a'b\nc", codeOf("discord.gg/x1"), "Discord Server", false))
			.toContain('game.get_player("a\\\'b\\nc")');
	});
});
