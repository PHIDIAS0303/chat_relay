import {Type, type Static} from "@sinclair/typebox";
import {Check as matches} from "@sinclair/typebox/value";
import {isDiscordId} from "./channels.js";

// Commands that somebody in Discord may run in a game. An admin writes the command and names its parameters. The game
// gets the values after the command, in the order of the parameters. None can hold a space, a quote or a new line.

/** A reviewed removal also checks what Discord currently advertises under that name. */
export type CommandRemoval = {name: string; command: DiscordCommand};
/** Edit the ID we inspected, or undo only the exact registration Discord just acknowledged. */
export type CommandGuard = {id: string} | {restoreIf: string};

export const MAX_COMMANDS = 50;
export const MAX_PARAMETERS = 10;
export const MAX_INSTANCES = 24;
export const MAX_GRANTS = 25;
export const MAX_DESCRIPTION = 100;
export const MAX_RUN = 500;
export const MAX_NAME = 32;
export const NAME_PATTERN = `^[a-z0-9_\\-]{1,${MAX_NAME}}$`;
const NAME = new RegExp(NAME_PATTERN);
export const CommandName = Type.String({pattern: NAME_PATTERN});

const ParameterSchema = Type.Object({
	/** Shown in Discord, where people fill it in. */
	name: Type.String(),
	/** For a player, Discord suggests names while somebody types. */
	type: Type.Union([Type.Literal("player"), Type.Literal("text"), Type.Literal("number")]),
	/** A hint, shown in Discord. */
	description: Type.String({maxLength: MAX_DESCRIPTION}),
}, {additionalProperties: false});
export type CommandParameter = Static<typeof ParameterSchema>;
/** The parameter that Chat Relay adds itself when there is more than one game server to choose from. */
export const SERVER = "server";

export const CommandSchema = Type.Object({
	enabled: Type.Boolean(),
	/** Shown in Discord. */
	description: Type.String({minLength: 1, maxLength: MAX_DESCRIPTION}),
	/** What the game runs, such as `/players online`. The values of the parameters follow it. */
	run: Type.String({maxLength: MAX_RUN}),
	parameters: Type.Array(ParameterSchema, {maxItems: MAX_PARAMETERS}),
	/** The IDs of the instances it can run on. Discord shows 25 choices, and one of them can be all servers. */
	servers: Type.Array(Type.Integer(), {minItems: 1, maxItems: MAX_INSTANCES}),
	/** Whether one use can run it on all of them. */
	allServers: Type.Boolean(),
	/** The Discord server that the roles belong to. */
	guild: Type.String(),
	/** An explicit grant for this server's Discord administrators. Older definitions have no grant. */
	allowDiscordAdmins: Type.Optional(Type.Boolean()),
	roles: Type.Array(Type.String(), {maxItems: MAX_GRANTS}),
	people: Type.Array(Type.String(), {maxItems: MAX_GRANTS}),
}, {additionalProperties: false});
export type DiscordCommand = Static<typeof CommandSchema>;

export const DISCORD_COMMANDS = "chat_relay.discord_commands";
/** By the name in Discord. */
export type Commands = Record<string, DiscordCommand>;

/** Whoever used a command, as Discord describes them at that moment. */
export interface CommandUser {
	readonly guild: string | null;
	readonly id: string;
	readonly roles: readonly string[];
	readonly bot: boolean;
	/** Has Discord's Administrator permission on that server. */
	readonly admin: boolean;
}

const oneWord = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_.-]{1,60}$/.test(value);

/** What is accepted for a parameter of each type. */
const TYPES: Record<CommandParameter["type"], {accepts(value: unknown): boolean, needs: string}> = {
	// Not only a known one, because a command can be about somebody who has never played here.
	player: {accepts: oneWord, needs: "the name of a player, without spaces"},
	text: {accepts: oneWord, needs: "one word: letters, digits, _, . and - only"},
	number: {accepts: value => Number.isSafeInteger(value), needs: "a whole number"},
};
/** What somebody filled in, by the name of the parameter. */
export type CommandValues = Readonly<Record<string, unknown>>;

/** Refused on purpose: a command or a value that cannot be used. The message is for whoever wrote it. */
export class InvalidValue extends Error {}

const ONE_LINE_COMMAND = /^\/[^\s\p{C}]+(?: [^\p{C}\p{Zl}\p{Zp}]*)?$/u;
// The last one is from ExpCluster. Other plugins can have their own.
const LUA = /^\/(?:c|command|sc|silent-command|mc|measured-command|_rcon)(?:\s|$)/i;

export const accepts = (type: CommandParameter["type"], value: unknown) => TYPES[type].accepts(value);

/** The command as a manual writes it, such as `/kick <player>`. */
export const usageOf = ({run, parameters}: DiscordCommand) => (
	[run.trimEnd(), ...parameters.map(({name}) => `<${name}>`)].join(" ")
);

function checkParameters({run, parameters}: DiscordCommand): void {
	const names = parameters.map(({name}) => name);
	if (!names.every(name => NAME.test(name))) {
		throw new InvalidValue("Expected parameter names of lowercase letters, digits, - and _");
	}
	if (names.includes(SERVER)) { throw new InvalidValue("Discord already asks for the server. Use another name."); }
	if (new Set(names).size !== names.length) {
		throw new InvalidValue("Expected a different name for each parameter");
	}
	// The admin decides what a script does. A value from Discord never becomes a part of it.
	if (names.length && LUA.test(run)) { throw new InvalidValue("A Lua command cannot have parameters"); }
}

/** Check a command as it was typed or stored. Throws InvalidValue with what is wrong. */
export function readCommand(name: string, raw: unknown): DiscordCommand {
	if (!NAME.test(name)) { throw new InvalidValue("Expected a name of lowercase letters, digits, - and _"); }
	if (!matches(CommandSchema, raw)) {
		throw new InvalidValue("Expected a description, a command, a server and who may use it");
	}
	if (new Set(raw.servers).size !== raw.servers.length) {
		throw new InvalidValue("Choose each server only once.");
	}
	if (!ONE_LINE_COMMAND.test(raw.run)) {
		throw new InvalidValue("Expected one line that starts with / and the name of a command");
	}
	checkParameters(raw);
	if (![raw.guild, ...raw.roles, ...raw.people].every(isDiscordId)) {
		throw new InvalidValue("Expected Discord IDs");
	}
	// Discord's role for everyone has the ID of the server.
	if (raw.roles.includes(raw.guild)) { throw new InvalidValue("A command cannot be for everyone"); }
	return raw;
}

/** Check the audience on each interaction, including player suggestions. */
export const mayUse = ({guild, roles, people, allowDiscordAdmins}: DiscordCommand, user: CommandUser) => (
	!user.bot && user.guild === guild
		&& ((allowDiscordAdmins === true && user.admin)
			|| people.includes(user.id) || user.roles.some(role => roles.includes(role)))
);

/** The line that the game runs. Throws InvalidValue when a value is missing or does not fit its parameter. */
export function commandLine({run, parameters}: DiscordCommand, values: CommandValues): string {
	return [run.trimEnd(), ...parameters.map(({name, type}) => {
		if (!accepts(type, values[name])) { throw new InvalidValue(`${name} needs ${TYPES[type].needs}.`); }
		return String(values[name]);
	})].join(" ");
}

const MAX_ANSWER = 1900;
export const cut = (text: string, length: number) => (
	text.length > length ? `${text.slice(0, length).replace(/[\uD800-\uDBFF]$/, "")}…` : text
);

/** The replies of several servers in one answer. Each gets the same room, so that none pushes another one out. */
export function answersText(answers: readonly {readonly server: string, readonly reply: string}[]): string {
	const room = Math.floor(MAX_ANSWER / answers.length) - 2;
	return answerText(answers.map(({server, reply}) => {
		const text = reply.trimEnd() || "Done.";
		return cut(`${server}:${text.includes("\n") ? "\n" : " "}${text}`, room);
	}).join("\n"));
}

/** The game's reply as Discord shows it: in a box, where nothing is formatting or a mention. */
export function answerText(reply: string): string {
	// An invisible character between two backticks keeps them from closing the box.
	const text = reply.trimEnd().replace(/`(?=`)/g, "`\u200b");
	if (!text.trim()) { return "Done. The game sent no reply."; }
	return `\`\`\`\n${cut(text, MAX_ANSWER)}\n\`\`\``;
}
