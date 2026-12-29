import {
	ApplicationCommandOptionType, MessageFlags, PermissionFlagsBits, PermissionsBitField, RESTJSONErrorCodes, Routes,
	type Interaction,
} from "discord.js";
import {describe, expect, it, vi} from "vitest";
import {answerInteraction, registration, syncCommands, type CommandRest} from "../../discord/commands.js";
import type {DiscordCommand} from "../../lib/discordCommands.js";

const guild = "100000000000000001";
const role = "200000000000000002";
const kick: DiscordCommand = {
	enabled: true, allServers: false,
	description: "Remove a player", run: "/kick", servers: [1, 2], guild, roles: [role], people: [],
	parameters: [{name: "player", type: "text", description: "Who to remove"}],
};
const names = new Map([[1, "Alpha"], [2, "Bravo"]]);

describe("a command in Discord", () => {
	it("asks for a server and for each parameter, and is hidden until an admin shows it", () => {
		expect(registration("kick", kick, names)).toEqual({
			name: "kick", description: "Remove a player", default_member_permissions: "0",
			options: [
				{
					type: ApplicationCommandOptionType.String, name: "server", description: "Where to run it",
					required: true, choices: [{name: "Alpha", value: "1"}, {name: "Bravo", value: "2"}],
				},
				{
					type: ApplicationCommandOptionType.String, name: "player", description: "Who to remove",
					required: true, max_length: 60,
				},
			],
		});
	});

	it("offers all servers only when an admin allowed it", () => {
		const [server] = registration("kick", {...kick, allServers: true}, names).options;
		expect(server).toMatchObject({
			choices: [{name: "Alpha"}, {name: "Bravo"}, {name: "All servers", value: "all"}],
		});
		const {options} = registration("online", {
			...kick, allServers: true, run: "/x", parameters: [], servers: [1],
		}, names);
		expect(options).toEqual([]);
	});

	it("asks for nothing when there is nothing to choose", () => {
		const online = {...kick, run: "/players online", parameters: [], servers: [1]};
		expect(registration("online", online, names).options).toEqual([]);
	});

	it("takes whole numbers only, and leaves out a server that is gone", () => {
		const {options} = registration("speed", {
			...kick, run: "/speed", parameters: [{name: "speed", type: "number", description: ""}], servers: [1, 2, 3],
		}, names);
		expect(options[0]).toMatchObject({choices: [{name: "Alpha"}, {name: "Bravo"}]});
		expect(options[1]).toMatchObject({
			// Discord needs a description, so the name is there when an admin wrote none.
			type: ApplicationCommandOptionType.Integer, name: "speed", description: "speed",
		});
	});
});

it("a player is text for which Discord asks for suggestions", () => {
	const {options} = registration("kick", {
		...kick, servers: [1], parameters: [{name: "player", type: "player", description: "  "}],
	}, names);
	expect(options).toEqual([{
		type: ApplicationCommandOptionType.String, name: "player", description: "player", max_length: 60,
		autocomplete: true, required: true,
	}]);
});

describe("the commands of a Discord server", () => {
	const {signal} = new AbortController();

	it("are added or replaced by name, and only our own removed ones are deleted", async () => {
		const rest = {
			post: vi.fn(async () => ({})), patch: vi.fn(), delete: vi.fn(async () => ({})),
			get: vi.fn(async () => [
				{id: "7", name: "old", type: 1}, {id: "8", name: "of-another-tool", type: 1},
				// In the menu of a message. It has nothing to do with /old.
				{id: "9", name: "old", type: 3},
			]),
		} satisfies CommandRest;
		const online = registration("online", {
			...kick, run: "/players online", parameters: [], servers: [1],
		}, names);
		await syncCommands(rest, "42", guild, [online], ["old", "never-added"], signal);
		expect(rest.post.mock.calls).toEqual([[Routes.applicationGuildCommands("42", guild), {body: online, signal}]]);
		expect(rest.delete.mock.calls).toEqual([[Routes.applicationGuildCommand("42", guild, "7"), {signal}]]);
	});

	it("are not asked for when none was removed", async () => {
		const rest = {post: vi.fn(), patch: vi.fn(), delete: vi.fn(), get: vi.fn()} satisfies CommandRest;
		await syncCommands(rest, "42", guild, [], [], signal);
		expect(rest.get).not.toHaveBeenCalled();
	});

	it("are left alone once nobody waits for the change, because it can be out of date", async () => {
		const stop = new AbortController();
		const rest = {
			post: vi.fn(), patch: vi.fn(), delete: vi.fn(),
			get: vi.fn(async () => { stop.abort(); return [{id: "7", name: "old", type: 1}]; }),
		} satisfies CommandRest;
		await expect(syncCommands(rest, "42", guild, [], ["old"], stop.signal)).rejects.toThrow();
		expect(rest.delete).not.toHaveBeenCalled();
	});
});

/** What discord.js makes of somebody who used /kick. */
/** The options of an interaction, as discord.js gives them. */
const filled = (options: Record<string, unknown>) => ({
	getString: (name: string) => options[name] ?? null,
	data: Object.entries(options).map(([name, value]) => ({name, value})),
});
function used(over: object = {}) {
	return {
		isChatInputCommand: () => true, isAutocomplete: () => false,
		commandName: "kick", guildId: guild, commandGuildId: guild,
		user: {id: "300000000000000003", username: "ada", bot: false},
		member: {displayName: "Ada", roles: {cache: new Map([[role, {}], [guild, {}]])}},
		options: filled({server: "1", player: "Bob"}),
		deferReply: vi.fn(), editReply: vi.fn(), ...over,
	};
}
const answer = (interaction: object, use = vi.fn(async () => "Kicked.")) => (
	answerInteraction(interaction as Interaction, {
		ours: (name, server) => name === "kick" && server === guild, use, suggest: () => [],
	}).then(() => use)
);

describe("somebody who uses a command", () => {
	it("is described with the roles they have now, and with a username instead of a nickname", async () => {
		const desk = await answer(used());
		expect(desk).toHaveBeenCalledExactlyOnceWith({
			name: "kick", server: 1, userName: "ada", values: {player: "Bob"},
			user: {guild, id: "300000000000000003", roles: [role, guild], bot: false, admin: false},
		});
	});

	it("can choose all servers", async () => {
		const desk = await answer(used({options: filled({server: "all", speed: 5})}));
		expect(desk).toHaveBeenCalledWith(expect.objectContaining({server: "all", values: {speed: 5}}));
	});

	it("has the same roles when Discord sends them as a list", async () => {
		const desk = await answer(used({member: {nick: "Ada", roles: [role]}}));
		expect(desk).toHaveBeenCalledWith(expect.objectContaining({userName: "ada", user: expect.objectContaining({
			roles: [role],
		})}));
	});

	it("gets a private answer that notifies nobody", async () => {
		const interaction = used();
		await answer(interaction);
		expect(interaction.deferReply).toHaveBeenCalledWith({flags: MessageFlags.Ephemeral});
		expect(interaction.editReply).toHaveBeenCalledWith({content: "Kicked.", allowedMentions: {parse: []}});
	});

	it.each([
		["is an admin with Discord's Administrator permission", PermissionFlagsBits.Administrator, true],
		["is no admin with permission to manage roles", PermissionFlagsBits.ManageRoles, false],
	])("%s", async (_what, permissions, admin) => {
		const desk = await answer(used({memberPermissions: new PermissionsBitField(permissions)}));
		expect(desk).toHaveBeenCalledWith(expect.objectContaining({user: expect.objectContaining({admin})}));
	});

	it("has no roles without a server", async () => {
		const desk = await answer(used({guildId: null, member: null}));
		expect(desk).toHaveBeenCalledWith(expect.objectContaining({user: expect.objectContaining({
			guild: null, roles: [], admin: false,
		})}));
	});

	it.each([
		["with another name", {commandName: "factograph"}],
		["for every Discord server", {commandGuildId: null}],
		["of another Discord server", {commandGuildId: "100000000000000009"}],
	])("leaves a command %s to the tool it belongs to", async (_what, over) => {
		// Its options can have our names and other types, so not even those are read.
		const read = vi.fn();
		const foreign = used({...over, options: {getString: read, get data() { return read(); }}});
		expect(await answer(foreign)).not.toHaveBeenCalled();
		expect(foreign.deferReply).not.toHaveBeenCalled();
		expect(read).not.toHaveBeenCalled();
	});

	it("is not somebody who clicked a button", async () => {
		expect(await answer(used({isChatInputCommand: () => false}))).not.toHaveBeenCalled();
	});
});

describe("somebody who types a value", () => {
	const typing = (over: object = {}) => ({
		...used(), isChatInputCommand: () => false, isAutocomplete: () => true, respond: vi.fn(),
		options: {getString: () => "2", getFocused: () => ({name: "player", value: "ad"})}, ...over,
	});
	const suggest = vi.fn(() => [{name: "Ada (online on Bravo)", value: "Ada"}]);
	const ask = (interaction: object) => answerInteraction(interaction as Interaction, {
		ours: (name, server) => name === "kick" && server === guild, use: vi.fn(), suggest,
	});

	it("gets suggestions for the server that was chosen", async () => {
		const interaction = typing();
		await ask(interaction);
		expect(suggest).toHaveBeenCalledExactlyOnceWith({
			name: "kick", server: 2, parameter: "player", text: "ad",
			user: {guild, id: "300000000000000003", roles: [role, guild], bot: false, admin: false},
		});
		expect(interaction.respond).toHaveBeenCalledExactlyOnceWith([{name: "Ada (online on Bravo)", value: "Ada"}]);
		expect(interaction.deferReply).not.toHaveBeenCalled();
	});

	it("may have typed on before the suggestions arrive, which is no error", async () => {
		const fails = (code: number) => ask(typing({
			respond: async () => { throw Object.assign(new Error("Discord said no"), {code}); },
		}));
		await expect(fails(RESTJSONErrorCodes.UnknownInteraction)).resolves.toBeUndefined();
		await expect(fails(RESTJSONErrorCodes.MissingAccess)).rejects.toThrow("Discord said no");
	});

	it("gets none for a command of another tool", async () => {
		suggest.mockClear();
		const foreign = typing({commandName: "factograph"});
		await ask(foreign);
		expect(suggest).not.toHaveBeenCalled();
		expect(foreign.respond).not.toHaveBeenCalled();
	});
});
