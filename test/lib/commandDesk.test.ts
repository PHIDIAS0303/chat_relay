import {describe, expect, it, vi} from "vitest";
import {CommandDesk, type CommandUse, type SuggestionRequest} from "../../lib/commandDesk.js";
import type {DiscordCommand} from "../../lib/discordCommands.js";
import {mockLogger} from "../logger.js";

const guild = "100000000000000001";
const moderators = "200000000000000002";
const ada = {guild, id: "300000000000000003", roles: [moderators], bot: false, admin: false};
const kick: DiscordCommand = {
	enabled: true, allServers: false,
	description: "Remove a player", run: "/kick", servers: [1, 2], guild, roles: [moderators], people: [],
	parameters: [{name: "player", type: "player", description: ""}],
};

/** A cluster where Alpha runs and Bravo is stopped. */
function setup() {
	const commands = new Map([["kick", kick], ["off", {...kick, enabled: false}]]);
	const logger = {...mockLogger(), audit: vi.fn()};
	const run = vi.fn(async (_server: number, _line: string) => "Kicked.");
	const servers = new Map([[1, {name: "Alpha", running: true}], [2, {name: "Bravo", running: false}]]);
	let now = 0;
	const players = [
		{name: "Bob", online: new Set([1]), known: new Set([1])},
		{name: "Ada", online: new Set(), known: new Set([1])},
		{name: "Abe", online: new Set([1, 2]), known: new Set([1, 2])},
		// Played on another server only, never played, and a name that a command cannot take.
		{name: "Alan", online: new Set([3]), known: new Set([3])}, {name: "Admin", online: new Set(), known: new Set()},
		{name: "A b", online: new Set([1]), known: new Set([1])},
	].map(player => ({...player, online: player.online as Set<number>, known: player.known as Set<number>}));
	const desk = new CommandDesk({
		command: name => commands.get(name), server: id => servers.get(id), players: () => players, run,
	}, logger, () => now);
	const suggest = (over: Partial<SuggestionRequest> = {}) => desk.suggest({
		name: "kick", user: ada, server: null, parameter: "player", text: "", ...over,
	});
	const use = (over: Partial<CommandUse> = {}) => desk.use({
		name: "kick", user: ada, userName: "Ada", server: 1, values: {player: "Bob"}, ...over,
	});
	const wait = (seconds: number) => { now += seconds * 1000; };
	return {commands, servers, players, logger, run, use, suggest, wait};
}

describe("a use of a command", () => {
	it("checks the current administrator grant for suggestions, single and multi-instance runs", async () => {
		const {commands, servers, run, use, suggest} = setup();
		const user = {...ada, roles: [], admin: true};
		const restricted = {...kick, allServers: true};
		commands.set("kick", restricted);
		servers.set(2, {name: "Bravo", running: true});
		expect(suggest({user})).toEqual([]);
		expect(await use({user})).toBe("You cannot use this command.");
		expect(run).not.toHaveBeenCalled();

		commands.set("kick", {...restricted, allowDiscordAdmins: true});
		expect(suggest({user})).toContainEqual(expect.objectContaining({value: "Bob"}));
		await use({user, server: "all"});
		expect(run.mock.calls).toEqual([[1, "/kick Bob"], [2, "/kick Bob"]]);

		commands.set("kick", {...restricted, allowDiscordAdmins: false});
		expect(suggest({user})).toEqual([]);
		expect(await use({user, server: "all"})).toBe("You cannot use this command.");
		expect(run).toHaveBeenCalledTimes(2);
	});

	it("keeps a disabled command off even with the administrator grant", async () => {
		const {commands, run, use, suggest} = setup();
		commands.set("kick", {...kick, enabled: false, allowDiscordAdmins: true});
		const user = {...ada, roles: [], admin: true};
		expect(suggest({user})).toEqual([]);
		expect(await use({user})).toBe("This command is turned off.");
		expect(run).not.toHaveBeenCalled();
	});

	it("runs on the chosen server, answers with the reply and is logged", async () => {
		const {use, run, logger} = setup();
		expect(await use()).toBe("```\nKicked.\n```");
		expect(run.mock.calls).toEqual([[1, "/kick Bob"]]);
		expect(logger.audit.mock.calls).toEqual([
			['[Chat Relay] Discord user "Ada" (300000000000000003) runs /kick on Alpha: /kick Bob'],
			['[Chat Relay] Alpha replied to /kick: "Kicked."'],
		]);
	});

	it("needs no choice when there is one server", async () => {
		const {commands, use, run} = setup();
		commands.set("kick", {...kick, servers: [1]});
		await use({server: null});
		expect(run).toHaveBeenCalledWith(1, "/kick Bob");
	});

	it.each([
		["by a stranger", {user: {...ada, roles: []}}, "You cannot use this command."],
		["from another Discord server", {user: {...ada, guild: null}}, "You cannot use this command."],
		["that was deleted", {name: "ban"}, "This command is not available any more."],
		["that is turned off", {name: "off"}, "This command is turned off."],
		["without a server", {server: null}, "Choose a server."],
		["on a server it is not for", {server: 3}, "Choose a server."],
		["on a stopped server", {server: 2}, "Bravo is not running."],
		["with a second command in a value", {values: {player: "Bob /quit"}},
			"player needs the name of a player, without spaces."],
	])("%s runs nothing, says why and is logged", async (_what, over, answer) => {
		const {use, run, logger} = setup();
		expect(await use(over)).toBe(answer);
		expect(run).not.toHaveBeenCalled();
		expect(logger.audit).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("was refused"));
	});

	describe("on all servers at once", () => {
		it("gives one answer with a line for each, and logs each", async () => {
			const {commands, servers, use, run, logger} = setup();
			commands.set("kick", {...kick, allServers: true, servers: [1, 2, 3, 4, 9]});
			servers.set(3, {name: "Charlie", running: true}).set(4, {name: "Delta", running: true});
			run.mockImplementation(async server => {
				if (server === 4) { throw new Error("gone"); }
				return server === 1 ? "Kicked." : "One\nTwo\n";
			});
			expect(await use({server: "all"})).toBe([
				"```", "Alpha: Kicked.", "Bravo: not running", "Charlie:", "One", "Two",
				"Delta: The game did not answer, so the command may or may not have run." +
				" The controller's log says why.", "```",
			].join("\n"));
			expect(run.mock.calls).toEqual([[1, "/kick Bob"], [3, "/kick Bob"], [4, "/kick Bob"]]);
			expect(logger.audit.mock.calls.filter(([line]) => line.includes(" runs /kick on "))).toHaveLength(3);
		});

		it("does not wait for a server that hangs", async () => {
			vi.useFakeTimers();
			try {
				const {commands, servers, use, run, logger} = setup();
				commands.set("kick", {...kick, allServers: true, servers: [1, 3]});
				servers.set(3, {name: "Charlie", running: true});
				run.mockImplementation(server => (server === 1 ? new Promise(() => {}) : Promise.resolve("Kicked.")));
				const answer = use({server: "all"});
				await vi.advanceTimersByTimeAsync(30_000);
				expect(await answer).toMatch(/Alpha: The game did not answer.*\nCharlie: Kicked\./);
				expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("on Alpha"));
			} finally { vi.useRealTimers(); }
		});

		it("keeps the name of a server on its own line", async () => {
			const {commands, servers, use, logger} = setup();
			commands.set("kick", {...kick, allServers: true, servers: [1]});
			servers.set(1, {name: "Alpha\nBravo: Kicked.\u202e", running: true});
			expect(await use({server: "all"})).toBe("```\nAlpha Bravo: Kicked. : Kicked.\n```");
			for (const [line] of logger.audit.mock.calls) { expect(line).not.toMatch(/[\n\u202e]/); }
		});

		it("is refused unless an admin allowed it", async () => {
			const {use, run} = setup();
			expect(await use({server: "all"})).toBe("Choose a server.");
			expect(run).not.toHaveBeenCalled();
		});

		it("says when none is running", async () => {
			const {commands, use} = setup();
			commands.set("kick", {...kick, allServers: true, servers: [2, 9]});
			expect(await use({server: "all"})).toBe("Bravo is not running.");
		});

		it("leaves room for each server in one message", async () => {
			const {commands, servers, use, run} = setup();
			const ids = Array.from({length: 24}, (_, i) => i + 1);
			commands.set("kick", {...kick, allServers: true, servers: ids});
			for (const id of ids) { servers.set(id, {name: `Server ${id}`, running: true}); }
			run.mockResolvedValue("x".repeat(5000));
			const answer = await use({server: "all"});
			expect(answer.length).toBeLessThan(2000);
			for (const id of ids) { expect(answer).toContain(`Server ${id}: x`); }
		});
	});

	it("is checked again each time, so a removed role counts at once", async () => {
		const {commands, use, run} = setup();
		await use();
		commands.set("kick", {...kick, roles: ["200000000000000009"]});
		expect(await use()).toBe("You cannot use this command.");
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("cannot forge a line in the log", async () => {
		const {use, logger} = setup();
		await use({userName: 'Eve" (1) ran\n[audit] /quit\u202e\u2028'});
		expect(logger.audit.mock.calls[0][0]).not.toMatch(/[\n\u202e\u2028]/);
	});

	it("is limited for each person", async () => {
		const {use, run, wait} = setup();
		for (let i = 0; i < 3; i += 1) { await use(); }
		expect(await use()).toBe("Wait a moment before the next command.");
		expect(run).toHaveBeenCalledTimes(3);
		await use({user: {...ada, id: "300000000000000004"}});
		expect(run).toHaveBeenCalledTimes(4);
		wait(10);
		await use();
		expect(run).toHaveBeenCalledTimes(5);
	});

	it("that fails is our error: it is logged as one, and Discord gets no details", async () => {
		const {use, run, logger} = setup();
		run.mockRejectedValue(new Error("secret path"));
		expect(await use()).toBe(
			"The game did not answer, so the command may or may not have run. The controller's log says why.",
		);
		expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("secret path"));
	});
});

describe("suggestions while somebody types the name of a player", () => {
	it("are the players who are online, with where they are, and then others who played there", () => {
		const {suggest, run, logger} = setup();
		// Abe was on Bravo when it stopped.
		expect(suggest()).toEqual([
			{name: "Abe (online on Alpha)", value: "Abe"}, {name: "Bob (online on Alpha)", value: "Bob"},
			{name: "Ada", value: "Ada"},
		]);
		expect(run).not.toHaveBeenCalled();
		expect(logger.audit).not.toHaveBeenCalled();
	});

	it("contain what was typed, in small or capital letters", () => {
		const {suggest} = setup();
		expect(suggest({text: "AD"})).toEqual([{name: "Ada", value: "Ada"}]);
		expect(suggest({text: "/quit"})).toEqual([]);
	});

	it("are about the chosen server", () => {
		const {servers, suggest} = setup();
		servers.set(2, {name: "Bravo", running: true});
		expect(suggest({server: 2})).toEqual([{name: "Abe (online on Bravo)", value: "Abe"}]);
		expect(suggest({text: "Abe"})).toEqual([{name: "Abe (online on Alpha, Bravo)", value: "Abe"}]);
		expect(suggest({server: 3})).toEqual([]);
	});

	it("fit in Discord, which takes 25 of 100 letters", () => {
		const {players, servers, suggest} = setup();
		servers.set(1, {name: "😀".repeat(80), running: true});
		for (let i = 0; i < 40; i += 1) { players.push({...players[0], name: `Player_${i}`}); }
		const shown = suggest();
		expect(shown).toHaveLength(25);
		for (const {name} of shown) {
			expect(name.length).toBeLessThanOrEqual(100);
			expect(name.isWellFormed()).toBe(true);
		}
	});

	it.each([
		["to a stranger", {user: {...ada, roles: []}}],
		["for a command that is turned off", {name: "off"}],
		["for a command that was deleted", {name: "ban"}],
		["for something else", {parameter: "reason"}],
	])("are not shown %s", (_what, over) => {
		expect(setup().suggest(over)).toEqual([]);
	});

	it("are only for a parameter that is a player", () => {
		const {commands, suggest} = setup();
		commands.set("kick", {...kick, parameters: [{...kick.parameters[0], type: "text"}]});
		expect(suggest()).toEqual([]);
	});
});
