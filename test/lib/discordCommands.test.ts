import {describe, expect, it} from "vitest";
import {answerText, commandLine, mayUse, readCommand, type DiscordCommand} from "../../lib/discordCommands.js";

const guild = "100000000000000001";
const moderators = "200000000000000002";
const ada = "300000000000000003";

const online: DiscordCommand = {
	enabled: true, allServers: false,
	description: "Show who is online", run: "/players online", servers: [1], guild, roles: [moderators], people: [],
};
const score = {...online, run: "/build-score {player}"};
const speed = {...online, run: "/set-speed {number}"};

const moderator = {guild, id: "400000000000000004", roles: [moderators], bot: false, admin: false};
const stranger = {guild, id: "500000000000000005", roles: [], bot: false, admin: false};

describe("a command that an admin prepared", () => {
	it("is read as it was saved", () => {
		expect(readCommand("online", online)).toEqual(online);
	});

	it.each([
		["a name Discord does not take", "Who is online", {}],
		["no description", "online", {description: ""}],
		["text without a slash, which the game would show as chat", "online", {run: "hello"}],
		["a second line", "online", {run: "/players\n/quit"}],
		["a value nobody can fill in", "online", {run: "/kick {anything}"}],
		["a value as the name of the command", "online", {run: "/{player}"}],
		["a value in the name of the command", "online", {run: "/s{player} game.print(1)"}],
		["the same value twice", "online", {run: "/teleport {player} {player}"}],
		["no server of Factorio", "online", {servers: []}],
		["a Discord server without an ID", "online", {guild: "my server"}],
		["a role by its name", "online", {roles: ["Moderators"]}],
		["a setting that does not exist", "online", {everyone: true}],
	])("is refused with %s", (_reason, name, change) => {
		expect(() => readCommand(name, {...online, ...change})).toThrow();
	});

	it.each(["/c", "/command", "/sc", "/silent-command", "/mc", "/measured-command", "/SC", "/_rcon"])(
		"can run Lua with %s, but then takes no values", start => {
			expect(readCommand("lua", {...online, run: `${start} rcon.print(1)`}).run).toContain("rcon.print");
			expect(() => readCommand("lua", {...online, run: `${start} rcon.print("{player}")`})).toThrow(/Lua/);
		},
	);
});

describe("who may use a command", () => {
	it("is somebody with a chosen role, or a chosen person", () => {
		expect(mayUse(online, moderator)).toBe(true);
		expect(mayUse({...online, roles: [], people: [ada]}, {...stranger, id: ada})).toBe(true);
	});

	it("is an admin of its Discord server, also when nobody was chosen", () => {
		expect(mayUse({...online, roles: []}, {...stranger, admin: true})).toBe(true);
	});

	it.each([
		["a stranger", online, stranger],
		["an admin of another Discord server", online, {...stranger, admin: true, guild: "100000000000000009"}],
		["anybody else, until a role or a person is chosen", {...online, roles: []}, moderator],
		["the same role ID on another Discord server", online, {...moderator, guild: "100000000000000009"}],
		["a direct message", online, {...moderator, guild: null}],
		["a bot", online, {...moderator, bot: true, admin: true}],
	])("is not %s", (_who, command, member) => {
		expect(mayUse(command, member)).toBe(false);
	});

	it("is not everyone, although Discord gives that role the ID of the server", () => {
		expect(() => readCommand("online", {...online, roles: [guild]})).toThrow(/everyone/);
	});
});

describe("what the game gets", () => {
	it("is the command with the values in their places", () => {
		expect(commandLine(online, {})).toBe("/players online");
		expect(commandLine(score, {player: "Ada_1.x-y"})).toBe("/build-score Ada_1.x-y");
		expect(commandLine(speed, {number: -2})).toBe("/set-speed -2");
	});

	it.each([
		"", " ", "Ada /quit", "Ada\n/quit", 'Ada")game.print("x', "{number}", "$&", "Ada\u2028", "Ädä", "a".repeat(61),
		5, undefined,
	])("is never the player name %j", player => {
		expect(() => commandLine(score, {player})).toThrow(/player/);
	});

	it.each([1.5, NaN, Infinity, 1e21, "1", undefined])(
		"is never the number %s", number => {
			expect(() => commandLine(speed, {number})).toThrow(/number/);
		},
	);
});

describe("the answer in Discord", () => {
	it("shows the game's reply as it is", () => {
		const reply = "Online players (1):\n  Ada (online)";
		expect(answerText(`${reply}\n`)).toBe(`\`\`\`\n${reply}\n\`\`\``);
	});

	it("says so when the game replied nothing", () => {
		expect(answerText(" \n")).toBe("Done. The game sent no reply.");
	});

	it("cannot leave its box", () => {
		const text = answerText("``` @everyone **hi** ```");
		expect(text.slice(3, -3)).not.toContain("``");
	});

	it("fits in one message", () => {
		const text = answerText("😀".repeat(3000));
		expect(text.length).toBeLessThanOrEqual(2000);
		expect(text).toMatch(/…\n```$/);
		expect(text.isWellFormed()).toBe(true);
	});
});
