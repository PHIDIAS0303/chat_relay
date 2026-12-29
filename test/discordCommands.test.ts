import {PermissionError, ValidationError} from "@clusterio/lib";
import {afterEach, beforeEach, describe, expect, it, vi, type MockInstance} from "vitest";
import {DiscordBot} from "../discord/bot.js";
import type {CommandHandler} from "../discord/commands.js";
import type {CommandUse} from "../lib/commandDesk.js";
import {
	DiscordCommandsRequest, RunCommandRequest, SaveDiscordCommandRequest, type Replace,
} from "../lib/commandMessages.js";
import {FindPeopleRequest, ListRolesRequest} from "../lib/lookupMessages.js";
import {DISCORD_COMMANDS, type DiscordCommand} from "../lib/discordCommands.js";
import {controllerConfig, fromControl, operator, startController} from "./controller.js";

/* Discord commands on the real controller half: who may save one, what Discord is told, and what a game gets. */

const guild = "100000000000000001";
const role = "200000000000000002";
const kick: DiscordCommand = {
	enabled: true, allServers: false,
	description: "Remove a player", run: "/kick", servers: [1], guild, roles: [role], people: [],
	parameters: [{name: "player", type: "text", description: ""}],
};
const use: CommandUse = {
	name: "kick", server: null, userName: "Ada", values: {player: "Bob"},
	user: {guild, id: "300000000000000003", roles: [role], bot: false, admin: false},
};

let publish: MockInstance<DiscordBot["updateCommands"]>;
let existing: MockInstance<DiscordBot["inspectCommand"]>;
beforeEach(() => {
	publish = vi.spyOn(DiscordBot.prototype, "updateCommands").mockResolvedValue(true);
	existing = vi.spyOn(DiscordBot.prototype, "inspectCommand").mockResolvedValue({});
});
afterEach(() => { vi.restoreAllMocks(); });

async function setup(saved: Record<string, unknown> = {}) {
	const cluster = await startController({
		instances: [{id: 1}, {id: 2}, {id: 3, settings: {"instance.is_template": true}}],
		settings: {[DISCORD_COMMANDS]: saved},
	});
	const {call, controller} = cluster;
	controller.wsServer.controlConnections.set(1, {user: {id: "grace"}});
	return {
		...cluster,
		save: (
			command: DiscordCommand | null, expected: DiscordCommand | null = null,
			name = "kick", replace: Replace = false,
		) => (
			call(new SaveDiscordCommandRequest(name, command, expected, replace), fromControl())
		),
		list: () => call(new DiscordCommandsRequest()),
		stored: () => controller.config.get(DISCORD_COMMANDS),
	};
}

describe("who may save a command", () => {
	const both = ["chat_relay.commands.manage", "core.instance.send_rcon"];

	it("is somebody who may also send commands to a game directly", () => {
		expect(() => SaveDiscordCommandRequest.permission(operator("ada", both) as never)).not.toThrow();
		for (const one of both) {
			const user = operator("eve", [one, "core.controller.update_config"]);
			expect(() => SaveDiscordCommandRequest.permission(user as never)).toThrow(PermissionError);
		}
	});

	it("is told apart from who may see the commands and the roles", () => {
		expect(DiscordCommandsRequest.permission).toBe("chat_relay.commands.manage");
		expect(ListRolesRequest.permission).toBe("chat_relay.commands.manage");
		expect(FindPeopleRequest.permission).toBe("chat_relay.commands.manage");
	});

	it("is nobody through Clusterio's own settings", () => {
		const config = controllerConfig();
		expect(() => config.set(DISCORD_COMMANDS, {kick}, "control")).toThrow(/not accessible/);
		expect(() => config.setProp(DISCORD_COMMANDS, "kick", kick, "control")).toThrow(/not accessible/);
	});
});

describe("saving a command", () => {
	it("puts it in Discord and keeps it", async () => {
		const {save, list} = await setup();
		await save(kick);
		expect(publish.mock.calls).toEqual([
			[guild, [expect.objectContaining({name: "kick"})], [], expect.any(AbortSignal), undefined],
		]);
		expect(await list()).toEqual({kick});
	});

	it("keeps nothing that Discord refused", async () => {
		const {save, stored, logger} = await setup();
		publish.mockRejectedValueOnce(new Error("Missing Access"));
		await expect(save(kick)).rejects.toThrow(/log says why/);
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Missing Access"));
		publish.mockResolvedValueOnce(false);
		await expect(save(kick)).rejects.toThrow(/not connected/);
		expect(stored()).toEqual({});
	});

	it.each([
		["Lua with a parameter", {...kick, run: "/sc game.print(1)"}],
		["a server that does not exist", {...kick, servers: [9]}],
		["a template, which never runs", {...kick, servers: [3]}],
	])("refuses %s before Discord hears of it", async (_what, command) => {
		const {save, stored} = await setup();
		await expect(save(command)).rejects.toThrow(ValidationError);
		expect(publish).not.toHaveBeenCalled();
		expect(stored()).toEqual({});
	});

	it("does not overwrite what somebody else saved in the meantime", async () => {
		const {save, stored} = await setup();
		const results = await Promise.all([save(kick), save({...kick, description: "Mine"})]);
		expect(results).toEqual([{saved: true, note: null}, {saved: false, stored: kick}]);
		expect(await save(null, {...kick, enabled: false})).toEqual({saved: false, stored: kick});
		expect(await save(kick, kick, "gone")).toEqual({saved: false, stored: null});
		expect(stored()).toEqual({kick});
	});

	it("takes the command off the Discord server that it was on before", async () => {
		const {save} = await setup({kick});
		const other = "100000000000000009";
		await save({...kick, guild: other}, kick);
		expect(publish.mock.calls.map(([server, wanted, removed]) => [server, wanted.length, removed])).toEqual([
			[other, 1, []], [guild, 0, [expect.objectContaining({name: "kick"})]],
		]);
	});

	it("is done when only the old Discord server cannot be reached, and says so", async () => {
		const {save, stored} = await setup({kick});
		const next = {...kick, guild: "100000000000000009"};
		publish.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("Unknown Guild"));
		expect(await save(next, kick)).toEqual({
			saved: true, note: expect.stringContaining("Could not confirm removal of /kick"),
		});
		expect(stored()).toEqual({kick: next});
	});

	it("rejects duplicate servers both on save and when reading old settings", async () => {
		const invalid = {...kick, servers: [1, 1], allServers: true};
		const {save, list} = await setup({invalid});
		expect(await list()).toEqual({});
		await expect(save(invalid)).rejects.toThrow(/server.*once/);
		expect(publish).not.toHaveBeenCalled();
	});

	it("checks the limit again when two saves compete for the last slot", async () => {
		const many = Object.fromEntries(Array.from({length: 49}, (_, i) => [`c${i}`, kick]));
		const {save, stored} = await setup(many);
		const results = await Promise.allSettled([save(kick), save(kick, null, "other")]);
		expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
		expect(publish).toHaveBeenCalledTimes(1);
		expect(stored()).toEqual({...many, kick});
	});

	it("stops when the bot changes during lookup", async () => {
		const {save, stored} = await setup();
		const lookup = Promise.withResolvers<Awaited<ReturnType<DiscordBot["inspectCommand"]>>>();
		existing.mockReturnValueOnce(lookup.promise);
		const result = save(kick);
		await vi.waitFor(() => expect(existing).toHaveBeenCalledOnce());
		Object.defineProperty(existing.mock.instances[0], "commandSession", {value: "new session"});
		lookup.resolve({});
		await expect(result).rejects.toThrow(/bot changed/i);
		expect(publish).not.toHaveBeenCalled();
		expect(stored()).toEqual({});
	});

	it("is limited to 50 commands", async () => {
		const many = Object.fromEntries(Array.from({length: 50}, (_, i) => [`c${i}`, kick]));
		const {save} = await setup(many);
		await expect(save(kick)).rejects.toThrow(/up to 50/);
	});

	it("keeps an entry that cannot be used, so that somebody can repair it", async () => {
		const broken = {...kick, roles: [guild]};
		const {save, stored} = await setup({broken});
		await save(kick);
		expect(stored()).toEqual({broken, kick});
	});

	it("also works for a name that JavaScript uses itself", async () => {
		const {save, list} = await setup();
		await save(kick, null, "__proto__");
		expect(Object.entries(await list() as object)).toEqual([["__proto__", kick]]);
	});

	it("gives up when Discord does not answer, so that the next save can go on", async () => {
		vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
		try {
			const {save, stored} = await setup();
			publish.mockReturnValueOnce(new Promise(() => {}));
			const stuck = expect(save(kick)).rejects.toThrow(/log says why/);
			const next = save(kick, null, "other");
			await vi.advanceTimersByTimeAsync(15_000);
			await stuck;
			await next;
			expect(stored()).toEqual({other: kick});
			// What is late must not change Discord any more.
			expect(publish.mock.calls.map(([, , , signal]) => signal.aborted)).toEqual([true, false]);
		} finally { vi.useRealTimers(); }
	});

	it("is in the log with the user", async () => {
		const {save, logger} = await setup();
		await save(kick);
		await save({...kick, enabled: false}, kick);
		await save(null, {...kick, enabled: false});
		expect(logger.audit.mock.calls.map(([line]) => line)).toEqual([
			`[Chat Relay] User "grace" saved the Discord command /kick: ${JSON.stringify(kick)}`,
			`[Chat Relay] User "grace" saved the Discord command /kick: ${JSON.stringify({...kick, enabled: false})}`,
			'[Chat Relay] User "grace" deleted the Discord command /kick',
		]);
	});

	it("is in the log as soon as it counts, and not when nothing was deleted", async () => {
		const {save, logger} = await setup({kick});
		publish.mockReturnValueOnce(new Promise(() => {}));
		void save(null, kick);
		await save(null, null, "gone");
		expect(logger.audit.mock.calls).toEqual([
			['[Chat Relay] User "grace" deleted the Discord command /kick'],
		]);
	});
});

const byId: DiscordCommand["parameters"] = [{name: "id", type: "number", description: ""}];

describe("a name that the bot already uses for something else", () => {
	const other = {entry: {id: "7", taken: "Vote to kick somebody", matches: false, identity: "reviewed"}};

	it("is not replaced until the admin agrees", async () => {
		const {save, stored} = await setup();
		existing.mockResolvedValue(other);
		const result = await save(kick) as {taken: string, session: string};
		expect(result).toEqual({
			saved: false, taken: "Vote to kick somebody", session: expect.any(String), identity: "reviewed",
		});
		expect(publish).not.toHaveBeenCalled();
		expect(stored()).toEqual({});
		const {taken, session} = result;
		expect(await save(kick, null, "kick", {taken, session})).toMatchObject({saved: false});
		expect(publish).not.toHaveBeenCalled();
		expect(await save(kick, null, "kick", {taken, session, identity: "reviewed"})).toEqual({
			saved: true, note: null,
		});
		expect(stored()).toEqual({kick});
	});

	it("checks the bot and the description again after confirmation", async () => {
		const {save, stored} = await setup();
		existing.mockResolvedValue(other);
		const {taken, session} = await save(kick) as {taken: string, session: string};
		existing.mockResolvedValueOnce({entry: {...other.entry, taken: "Different command"}});
		expect(await save(kick, null, "kick", {session, taken})).toMatchObject({taken: "Different command"});
		Object.defineProperty(existing.mock.instances[0], "commandSession", {value: "new session"});
		await expect(save(kick, null, "kick", {session, taken})).rejects.toThrow(/bot changed/i);
		expect(publish).not.toHaveBeenCalled();
		expect(stored()).toEqual({});
	});

	it("is also found on the Discord server that a command moves to", async () => {
		const {save, stored} = await setup({kick});
		existing.mockResolvedValue(other);
		const moved = {...kick, guild: "100000000000000009"};
		expect(await save(moved, kick)).toMatchObject({saved: false, taken: "Vote to kick somebody"});
		expect(existing).toHaveBeenLastCalledWith(moved.guild, "kick", undefined, expect.any(AbortSignal));
		expect(stored()).toEqual({kick});
	});

	it("is also found after the bot was replaced with one that has such a command", async () => {
		const {save} = await setup({kick});
		existing.mockResolvedValue(other);
		expect(await save({...kick, servers: [2]}, kick)).toMatchObject({saved: false, taken: "Vote to kick somebody"});
	});

	it("is free for a change of our own command", async () => {
		const {save} = await setup({kick});
		existing.mockResolvedValue({entry: {id: "7", taken: kick.description, matches: true, identity: "owned"}});
		expect(await save({...kick, description: "Kick a player"}, kick)).toEqual({saved: true, note: null});
	});

	it("is not guessed: nothing is saved when Discord does not say what the bot has", async () => {
		const {save, stored} = await setup();
		existing.mockRejectedValueOnce(new Error("Missing Access"));
		await expect(save(kick)).rejects.toThrow(/log says why/);
		existing.mockResolvedValueOnce(null);
		await expect(save(kick)).rejects.toThrow(/not connected/);
		expect(publish).not.toHaveBeenCalled();
		expect(stored()).toEqual({});
	});
});

describe("taking access away", () => {
	it.each([
		["turning a command off", {enabled: false}],
		["removing a role", {roles: []}],
		["changing what runs", {run: "/warn"}],
		["choosing other people", {roles: [], people: ["300000000000000003"]}],
	])("by %s counts at once and does not need Discord, which never knew about it", async (_what, change) => {
		const {save, stored} = await setup({kick});
		publish.mockRejectedValue(new Error("Discord is down"));
		await save({...kick, ...change}, kick);
		expect(stored()).toEqual({kick: {...kick, ...change}});
		expect(publish).not.toHaveBeenCalled();
	});

	it("works for a command whose game server was deleted", async () => {
		const old = {...kick, servers: [1, 9]};
		const {save, stored} = await setup({kick: old});
		await save({...old, enabled: false}, old);
		expect(stored()).toEqual({kick: {...old, enabled: false}});
	});

	it("during another change leaves Discord with what is stored", async () => {
		const {save, stored} = await setup({kick});
		const answer = Promise.withResolvers<{identity: string}>();
		publish.mockReturnValueOnce(answer.promise);
		const other = "100000000000000009";
		const moved = {...kick, guild: other, run: "/kick", parameters: byId};
		const change = save(moved, kick);
		await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
		const off = {...kick, enabled: false};
		await save(off, kick);
		answer.resolve({identity: "ours"});
		expect(await change).toEqual({saved: false, stored: off});
		expect(stored()).toEqual({kick: off});
		// Taken off the server that it was not moved to.
		expect(publish.mock.calls.slice(1).map(([server, wanted, removed]) => [server, wanted, removed]))
			.toEqual([[other, [], [expect.objectContaining({name: "kick"})]]]);

		publish.mockImplementationOnce(async () => { await save(kick, off); return {identity: "ours"}; });
		expect(await save({...off, run: "/kick", parameters: byId}, off)).toEqual({saved: false, stored: kick});
		expect(publish.mock.lastCall!.slice(0, 2)).toEqual([guild, [expect.objectContaining({
			options: [expect.objectContaining({name: "player"})],
		})]]);
	});

	it.each(["restored", "disconnected", "rejected"])(
		"keeps a command off and reports an uncertain Discord listing only when needed (%s)", async outcome => {
			const {save, stored, controller} = await setup({kick});
			const off = {...kick, enabled: false};
			publish.mockImplementationOnce(async () => {
				await save(off, kick);
				return {identity: "ours"};
			});
			if (outcome === "disconnected") { publish.mockResolvedValueOnce(false); }
			if (outcome === "rejected") { publish.mockRejectedValueOnce(new Error("Discord is down")); }
			const result = await save({...kick, description: "New wording"}, kick);
			expect(stored()).toEqual({kick: off});
			expect(publish).toHaveBeenCalledTimes(2);
			expect(publish.mock.lastCall![1]).toMatchObject([{description: kick.description}]);
			expect(await useKick()).toBe("This command is turned off.");
			expect(controller.sendTo).not.toHaveBeenCalled();
			const note = "Discord may still show your unsaved edit to /kick.";
			expect(result).toEqual({saved: false, stored: off, ...outcome !== "restored" && {note}});
		},
	);

	it("does not wait for a save that hangs in Discord", async () => {
		const {save, stored} = await setup({kick});
		publish.mockReturnValueOnce(new Promise(() => {}));
		void save(kick, null, "other").catch(() => {});
		await save({...kick, enabled: false}, kick);
		expect(stored()).toEqual({kick: {...kick, enabled: false}});
	});
});

describe("deleting a command", () => {
	it("stops it at once, even when Discord cannot be reached", async () => {
		const {save, stored} = await setup({kick});
		publish.mockResolvedValue(false);
		expect(await save(null, kick)).toEqual({
			saved: true, note: expect.stringContaining("Could not confirm removal of /kick"),
		});
		expect(stored()).toEqual({});
		expect(handler().ours("kick", guild)).toBe(false);
	});
});

/** What the controller gave its bot for commands. */
const handler = () => (publish.mock.contexts.at(-1) as unknown as {commands: CommandHandler}).commands;
const useKick = () => handler().use(use);

it("opens the connection for commands with the first one", async () => {
	const listen = vi.spyOn(DiscordBot.prototype, "listen").mockResolvedValue(true);
	const {save} = await setup();
	await save(kick);
	await vi.waitFor(() => expect(listen).toHaveBeenLastCalledWith(false, true));
});

it("says when Discord did not list roles or people, so that the form can ask for IDs", async () => {
	const {call} = await setup();
	expect(await call(new ListRolesRequest(guild))).toEqual({listed: false, roles: []});
	expect(await call(new FindPeopleRequest(guild, "ada"))).toEqual({listed: false, people: []});
});

describe("using a saved command", () => {
	it("revokes administrator access offline and refuses a stale save that would restore it", async () => {
		const {save, controller, stored} = await setup();
		const old = {...kick, allowDiscordAdmins: true};
		const current = {...kick, allowDiscordAdmins: false};
		await save(old);
		const admin = {...use, user: {...use.user, admin: true, roles: []}};
		controller.sendTo.mockResolvedValue("Kicked.");
		await handler().use(admin);
		expect(controller.sendTo).toHaveBeenCalledTimes(1);
		const desk = handler();
		publish.mockClear().mockRejectedValue(new Error("Discord is down"));
		await save(current, old);
		expect(await save({...old, enabled: false}, old)).toEqual({saved: false, stored: current});
		expect(stored()).toEqual({kick: current});
		expect(await desk.use(admin)).toBe("You cannot use this command.");
		expect(controller.sendTo).toHaveBeenCalledTimes(1);
		expect(publish).not.toHaveBeenCalled();
	});

	it("is only for our commands on their own Discord server", async () => {
		const {save} = await setup();
		await save(kick);
		expect(handler().ours("kick", guild)).toBe(true);
		expect(handler().ours("kick", "100000000000000009")).toBe(false);
		expect(handler().ours("factograph", guild)).toBe(false);
	});

	it("sends one line to the instance and answers with the reply", async () => {
		const {save, controller} = await setup();
		await save(kick);
		controller.sendTo.mockResolvedValue("Kicked.");
		expect(await useKick()).toBe("```\nKicked.\n```");
		expect(controller.sendTo.mock.calls).toEqual([[{instanceId: 1}, new RunCommandRequest("/kick Bob")]]);
	});
});

it("a command that a config file holds wrongly is ignored and named in the log once", async () => {
	const {list, logger} = await setup({kick, everyone: {...kick, roles: [guild]}});
	expect(await list()).toEqual({kick});
	await list();
	const about = logger.warn.mock.calls.filter(([text]) => String(text).includes("everyone"));
	expect(about).toHaveLength(1);
});

it("suggests the players that Clusterio knows, only for that Discord server", async () => {
	const asPlayer: DiscordCommand = {...kick, parameters: [{name: "player", type: "player", description: ""}]};
	const {controller, save} = await setup();
	await save(asPlayer);
	const users = controller.users as Map<string, unknown>;
	users.set("ada", {name: "Ada", instances: new Set(), instanceStats: new Map([[1, {}]])});
	users.set("bob", {name: "Bob", instances: new Set([1]), instanceStats: new Map([[1, {}]])});
	// An account that never played.
	users.set("grace", {name: "Grace", instances: new Set(), instanceStats: new Map()});
	const ask = {name: "kick", server: null, parameter: "player", text: "", user: use.user};
	expect(handler().suggest(ask)).toEqual([
		{name: "Bob (online on Instance 1)", value: "Bob"}, {name: "Ada", value: "Ada"},
	]);
	expect(handler().suggest({...ask, user: {...use.user, guild: "100000000000000009"}})).toEqual([]);
});
