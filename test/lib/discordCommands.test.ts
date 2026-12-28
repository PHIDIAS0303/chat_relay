import {Check as matches} from "@sinclair/typebox/value";
import {describe, expect, it} from "vitest";
import {SaveDiscordCommandRequest} from "../../lib/commandMessages.js";
import {answerText, commandLine, mayUse, readCommand, usageOf, type DiscordCommand} from "../../lib/discordCommands.js";

const guild = "100000000000000001";
const moderators = "200000000000000002";
const ada = "300000000000000003";

const online: DiscordCommand = {
	enabled: true, allServers: false,
	description: "Show who is online", run: "/players online", parameters: [],
	servers: [1], guild, roles: [moderators], people: [],
};
const text = (name: string) => ({name, type: "text" as const, description: "Who it is about"});
const number = (name: string) => ({name, type: "number" as const, description: ""});
const score: DiscordCommand = {...online, run: "/build-score", parameters: [text("player")]};
const speed: DiscordCommand = {...online, run: "/set-speed", parameters: [number("speed")]};
const move: DiscordCommand = {...online, run: "/move", parameters: [text("who"), number("x"), number("y")]};

const moderator = {guild, id: "400000000000000004", roles: [moderators], bot: false, admin: false};
const stranger = {guild, id: "500000000000000005", roles: [], bot: false, admin: false};

describe("a command that an admin prepared", () => {
	it("has the same rule for its name and the names of its parameters, and says which rule", () => {
		const schema = SaveDiscordCommandRequest.jsonSchema;
		for (const [name, allowed] of [
			["a".repeat(32), true], ["a".repeat(33), false],
			["UPPER", false], ["bad name", false], ["valid-name_2", true],
		] as const) {
			expect(matches(schema, new SaveDiscordCommandRequest(name, online, null, false))).toBe(allowed);
			const read = () => readCommand("list", {...online, parameters: [text(name)]});
			if (allowed) { expect(read).not.toThrow(); } else { expect(read).toThrow(/parameter names of lowercase/); }
		}
	});

	it("is read as it was saved", () => {
		expect(readCommand("online", online)).toEqual(online);
		expect(readCommand("move", move)).toEqual(move);
	});

	it("is shown with the names of its parameters in their order", () => {
		expect(usageOf(move)).toBe("/move <who> <x> <y>");
		expect(usageOf(online)).toBe("/players online");
	});

	it.each([
		["a name Discord does not take", "Who is online", {}],
		["no description", "online", {description: ""}],
		["text without a slash, which the game would show as chat", "online", {run: "hello"}],
		["a second line", "online", {run: "/players\n/quit"}],
		["a parameter of an unknown type", "online", {parameters: [{...text("a"), type: "lua"}]}],
		["the same parameter twice", "online", {parameters: [text("a"), number("a")]}],
		["a parameter that Discord cannot show", "online", {parameters: [text("Who is it")]}],
		["a parameter with the name of our own", "online", {parameters: [text("server")]}],
		["more parameters than people would fill in", "online", {parameters: [..."abcdefghijk"].map(text)}],
		["no server of Factorio", "online", {servers: []}],
		["a Discord server without an ID", "online", {guild: "my server"}],
		["a role by its name", "online", {roles: ["Moderators"]}],
		["a setting that does not exist", "online", {everyone: true}],
	])("is refused with %s", (_reason, name, change) => {
		expect(() => readCommand(name, {...online, ...change})).toThrow();
	});

	it.each(["/c", "/command", "/sc", "/silent-command", "/mc", "/measured-command", "/SC", "/_rcon"])(
		"can run Lua with %s, but then takes no parameters", start => {
			expect(readCommand("lua", {...online, run: `${start} rcon.print(1)`}).run).toContain("rcon.print");
			expect(() => readCommand("lua", {...score, run: `${start} rcon.print(1)`})).toThrow(/Lua/);
		},
	);
});

describe("who may use a command", () => {
	it("is somebody with a chosen role, or a chosen person", () => {
		expect(mayUse(online, moderator)).toBe(true);
		expect(mayUse({...online, roles: [], people: [ada]}, {...stranger, id: ada})).toBe(true);
	});

	it("requires a separate opt-in for all Discord administrators, including on older commands", () => {
		const admin = {...stranger, admin: true};
		const legacy = {...online, roles: []};
		expect(mayUse(legacy, admin)).toBe(false);
		expect(mayUse({...legacy, allowDiscordAdmins: false}, admin)).toBe(false);
		const allowed = readCommand("online", {...legacy, allowDiscordAdmins: true});
		expect(mayUse(allowed, admin)).toBe(true);
		expect(mayUse(allowed, stranger)).toBe(false);
		expect(mayUse(allowed, {...admin, guild: null})).toBe(false);
		expect(mayUse(allowed, {...admin, guild: "100000000000000009"})).toBe(false);
		expect(mayUse(allowed, {...admin, bot: true})).toBe(false);
		expect(() => readCommand("online", {...legacy, allowDiscordAdmins: "false"})).toThrow();
	});

	it("honors explicit people and roles regardless of their Discord administrator status", () => {
		const restricted = {...online, allowDiscordAdmins: false};
		expect(mayUse(restricted, {...moderator, admin: true})).toBe(true);
		expect(mayUse({...restricted, people: [ada]}, {...stranger, id: ada, admin: true})).toBe(true);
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
	it("is the command, and then the values in the order of the parameters", () => {
		expect(commandLine(online, {})).toBe("/players online");
		expect(commandLine(score, {player: "Ada_1.x-y"})).toBe("/build-score Ada_1.x-y");
		expect(commandLine(speed, {speed: -2})).toBe("/set-speed -2");
		expect(commandLine(move, {x: 1, y: 2, who: "Ada"})).toBe("/move Ada 1 2");
	});

	it.each([
		"", " ", "Ada /quit", "Ada\n/quit", 'Ada")game.print("x', "<player>", "$&", "Ada\u2028", "Ädä", "a".repeat(61),
		5, undefined,
	])("is never the text or the player %j", player => {
		expect(() => commandLine(score, {player})).toThrow(/^player needs one word/);
		const [parameter] = score.parameters;
		expect(() => commandLine({...score, parameters: [{...parameter, type: "player"}]}, {player}))
			.toThrow("player needs the name of a player, without spaces.");
	});

	it.each([1.5, NaN, Infinity, 1e21, "1", undefined])(
		"is never the number %s", value => {
			expect(() => commandLine(speed, {speed: value})).toThrow("speed needs a whole number.");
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
		const shown = answerText("``` @everyone **hi** ```");
		expect(shown.slice(3, -3)).not.toContain("``");
	});

	it("fits in one message", () => {
		const shown = answerText("😀".repeat(3000));
		expect(shown.length).toBeLessThanOrEqual(2000);
		expect(shown).toMatch(/…\n```$/);
		expect(shown.isWellFormed()).toBe(true);
	});
});
