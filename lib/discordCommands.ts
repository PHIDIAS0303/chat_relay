import {Type, type Static} from "@sinclair/typebox";
import {Check as matches} from "@sinclair/typebox/value";
import {isDiscordId} from "./channels.js";

// Commands that somebody in Discord may run in a game. An admin writes the whole command. Whoever uses it can only
// fill in the values below, and none of them can hold a space, a quote or a new line.

export const CommandSchema = Type.Object({
	enabled: Type.Boolean(),
	/** Shown in Discord. */
	description: Type.String({minLength: 1, maxLength: 100}),
	/** What the game runs, such as `/players online` or `/build-score {player}`. */
	run: Type.String({maxLength: 500}),
	/** The IDs of the instances it can run on. Discord shows 25 choices, and one of them can be all servers. */
	servers: Type.Array(Type.Integer(), {minItems: 1, maxItems: 24}),
	/** Whether one use can run it on all of them. */
	allServers: Type.Boolean(),
	/** The Discord server that the roles belong to. */
	guild: Type.String(),
	roles: Type.Array(Type.String(), {maxItems: 25}),
	people: Type.Array(Type.String(), {maxItems: 25}),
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

/** What somebody can fill in, and what is accepted for it. */
const VALUES = {
	player: (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_.-]{1,60}$/.test(value),
	number: (value: unknown) => Number.isSafeInteger(value),
};
export type CommandValue = keyof typeof VALUES;
export type CommandValues = Partial<Record<CommandValue, unknown>>;

const WRONG: Record<CommandValue, string> = {
	player: "Expected the name of a player, without spaces.",
	number: "Expected a whole number.",
};

/** Refused on purpose: a command or a value that cannot be used. The message is for whoever wrote it. */
export class InvalidValue extends Error {}

const NAME = /^[a-z0-9_-]{1,32}$/;
const PLACE = /\{([^{}]*)\}/g;
// The name of the command is never a value. Otherwise people could choose what runs.
const ONE_LINE_COMMAND = /^\/[^\s{}\p{C}]+(?: [^\p{C}\p{Zl}\p{Zp}]*)?$/u;
// The last one is from ExpCluster. Other plugins can have their own.
const LUA = /^\/(?:c|command|sc|silent-command|mc|measured-command|_rcon)(?:\s|$)/i;

/** The values that a command asks for, in the order in which it uses them. */
export const valuesOf = ({run}: Pick<DiscordCommand, "run">) => (
	[...run.matchAll(PLACE)].map(([, name]) => name as CommandValue)
);

/** Check a command as it was typed or stored. Throws InvalidValue with what is wrong. */
export function readCommand(name: string, raw: unknown): DiscordCommand {
	if (!NAME.test(name)) { throw new InvalidValue("Expected a name of lowercase letters, digits, - and _"); }
	if (!matches(CommandSchema, raw)) {
		throw new InvalidValue("Expected a description, a command, a server and who may use it");
	}
	if (!ONE_LINE_COMMAND.test(raw.run)) {
		throw new InvalidValue("Expected one line that starts with / and the name of a command");
	}
	const values = valuesOf(raw);
	const unknown = values.find(value => !Object.hasOwn(VALUES, value));
	if (unknown !== undefined) { throw new InvalidValue(`Expected {player} or {number}, not {${unknown}}`); }
	if (new Set(values).size !== values.length) { throw new InvalidValue("Expected each value once"); }
	// The admin decides what a script does. A value from Discord never becomes a part of it.
	if (values.length && LUA.test(raw.run)) { throw new InvalidValue("A Lua command cannot take values from Discord"); }
	if (![raw.guild, ...raw.roles, ...raw.people].every(isDiscordId)) {
		throw new InvalidValue("Expected Discord IDs");
	}
	// Discord's role for everyone has the ID of the server.
	if (raw.roles.includes(raw.guild)) { throw new InvalidValue("A command cannot be for everyone"); }
	return raw;
}

/** Whether this person may use the command now: an admin of its Discord server, or somebody who was chosen. */
export const mayUse = ({guild, roles, people}: DiscordCommand, user: CommandUser) => (
	!user.bot && user.guild === guild
		&& (user.admin || people.includes(user.id) || user.roles.some(role => roles.includes(role)))
);

/** The line that the game runs. Throws InvalidValue when a value is missing or is not what the command asks for. */
export function commandLine(command: DiscordCommand, values: CommandValues): string {
	return command.run.replace(PLACE, (_place, name: CommandValue) => {
		if (!VALUES[name](values[name])) { throw new InvalidValue(WRONG[name]); }
		return String(values[name]);
	});
}

const MAX_ANSWER = 1900;
const cut = (text: string, length: number) => (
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
