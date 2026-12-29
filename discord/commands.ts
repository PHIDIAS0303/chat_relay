import {hash} from "node:crypto";
import {
	ApplicationCommandOptionType, ApplicationCommandType, MessageFlags, PermissionFlagsBits, RESTJSONErrorCodes, Routes,
	type ChatInputCommandInteraction, type Interaction,
} from "discord.js";
import {ALL_SERVERS, type CommandUse, type Suggestion, type SuggestionRequest} from "../lib/commandDesk.js";
import {
	SERVER, type CommandGuard, type CommandParameter, type CommandUser, type DiscordCommand,
} from "../lib/discordCommands.js";

const OPTION_TYPES = {
	player: {type: ApplicationCommandOptionType.String, max_length: 60, autocomplete: true},
	text: {type: ApplicationCommandOptionType.String, max_length: 60},
	number: {type: ApplicationCommandOptionType.Integer},
} as const satisfies Record<CommandParameter["type"], object>;

/**
 * A command as Discord takes it. Only Discord admins see a new one, until one of them shows it to a role in
 * Server Settings. That decides who sees it. Who may use it is checked here, each time.
 */
export function registration(name: string, command: DiscordCommand, serverNames: ReadonlyMap<number, string>) {
	const choices = command.servers.filter(id => serverNames.has(id))
		.map(id => ({name: serverNames.get(id)!.slice(0, 100), value: String(id)}));
	if (command.allServers) { choices.push({name: "All servers", value: ALL_SERVERS}); }
	const server = {
		type: ApplicationCommandOptionType.String, name: SERVER, description: "Where to run it",
		required: true, choices,
	} as const;
	// Discord needs a description.
	const parameters = command.parameters.map(({name: parameter, type, description}) => (
		{...OPTION_TYPES[type], name: parameter, description: description.trim() || parameter, required: true}
	));
	return {
		name, description: command.description, default_member_permissions: "0",
		options: [...command.servers.length > 1 ? [server] : [], ...parameters],
	};
}
export type Registration = ReturnType<typeof registration>;

/** Discord fills optional fields and can return object keys in any order. */
interface Published {
	name: string;
	description: string;
	default_member_permissions?: string | null;
	options?: readonly {
		type: number; name: string; description: string; required?: boolean; autocomplete?: boolean;
		min_length?: number; max_length?: number; min_value?: number; max_value?: number;
		choices?: readonly {name: string; value: number | string}[];
	}[];
}

function definition(command: Published) {
	return JSON.stringify([
		command.name, command.description.trim(), command.default_member_permissions,
		(command.options ?? []).map(option => [
			option.type, option.name, option.description.trim(), option.required ?? false, option.autocomplete ?? false,
			option.min_length, option.max_length, option.min_value, option.max_value,
			(option.choices ?? []).map(choice => [choice.name, choice.value]),
		]),
	]);
}

type Registered = Published & {id: string; version?: string; type: ApplicationCommandType};

/** A replacement approval is specific to this registration, including its Discord-assigned identity. */
export function checkRegistration(commands: Registered[], name: string, expected?: Registration) {
	const actual = commands.find(command => command.name === name);
	if (!actual) { return {}; }
	const value = definition(actual);
	return {entry: {
		id: actual.id, taken: actual.description,
		matches: expected !== undefined && value === definition(expected),
		identity: hash("sha256", JSON.stringify([actual.id, actual.version, value])),
	}};
}

/** The part of the REST client that is used here. discord.js's own fits. */
export interface CommandRest {
	get(route: `/${string}`, options: {signal: AbortSignal}): Promise<unknown>;
	patch(route: `/${string}`, options: {body: unknown, signal: AbortSignal}): Promise<unknown>;
	post(route: `/${string}`, options: {body: unknown, signal: AbortSignal}): Promise<unknown>;
	delete(route: `/${string}`, options: {signal: AbortSignal}): Promise<unknown>;
}

/** What people can type there after a slash. The menus of people and messages have names of their own. */
export async function listCommands(rest: CommandRest, application: string, guild: string, signal: AbortSignal) {
	const all = await rest.get(Routes.applicationGuildCommands(application, guild), {signal}) as Registered[];
	return all.filter(({type}) => type === ApplicationCommandType.ChatInput);
}

function receiptOf(sent: Registered | null, body: Registration, expectedId?: string) {
	if (!sent?.id || !sent.version || (expectedId && sent.id !== expectedId) || sent.name !== body.name) {
		return undefined;
	}
	const {entry} = checkRegistration([sent], body.name, body);
	return entry?.matches ? {identity: entry.identity} : undefined;
}

/** Undo a stale write only while the exact ID, version and definition we sent are still there. */
async function restore(
	rest: CommandRest, application: string, guild: string, target: string | Registration,
	wanted: Registration | undefined, identity: string, signal: AbortSignal,
) {
	const name = typeof target === "string" ? target : target.name;
	const commands = await listCommands(rest, application, guild, signal);
	signal.throwIfAborted();
	const current = commands.find(row => row.name === name);
	if (!current || checkRegistration([current], name).entry?.identity !== identity) {
		throw new Error("The Discord registration changed before it could be restored");
	}
	const route = Routes.applicationGuildCommand(application, guild, current.id);
	if (wanted) {
		const {description, options} = wanted;
		await rest.patch(route, {body: {description, options}, signal});
	} else {
		await rest.delete(route, {signal});
	}
}

/**
 * Add or replace these commands on a Discord server, and delete the removed ones by name. The bot can have commands
 * from another tool there. Those stay.
 */
export async function syncCommands(
	rest: CommandRest, application: string, guild: string,
	wanted: readonly Registration[], removed: readonly (string | Registration)[],
	signal: AbortSignal, guard?: CommandGuard,
): Promise<true | {identity: string}> {
	if (guard && "restoreIf" in guard) {
		if (wanted.length + removed.length !== 1) { throw new Error("Expected a single registration to restore"); }
		await restore(rest, application, guild, wanted[0] ?? removed[0], wanted[0], guard.restoreIf, signal);
		return true;
	}

	// Creating a command also overwrites any command of that name. Never use that operation
	// when we inspected an existing listing, even if the Discord ID has since disappeared.
	if (guard && (!guard.id || wanted.length !== 1 || removed.length)) {
		throw new Error("Expected a single registration to edit by ID");
	}
	const route = Routes.applicationGuildCommands(application, guild);
	let receipt: {identity: string} | undefined;
	for (const body of wanted) {
		signal.throwIfAborted();
		const sent = await (guard
			? rest.patch(Routes.applicationGuildCommand(application, guild, guard.id), {body, signal})
			: rest.post(route, {body, signal})) as Registered | null;
		if (wanted.length === 1) { receipt = receiptOf(sent, body, guard?.id); }
	}
	if (!removed.length) { return receipt ?? true; }
	for (const current of await listCommands(rest, application, guild, signal)) {
		const {id, name} = current;
		// Somebody can have added it again by the time a late list arrives.
		signal.throwIfAborted();
		const match = removed.find(row => (typeof row === "string" ? row : row.name) === name);
		if (match !== undefined) {
			if (typeof match !== "string" && definition(match) !== definition(current)) {
				throw new Error("A different command now has this name");
			}
			await rest.delete(Routes.applicationGuildCommand(application, guild, id), {signal});
		}
	}
	return true;
}

/** The roles somebody has now. Discord sends a list when discord.js does not know the server. */
function rolesOf(member: Interaction["member"]): string[] {
	if (!member) { return []; }
	return Array.isArray(member.roles) ? member.roles : [...member.roles.cache.keys()];
}

function readUser({guildId, user, member, memberPermissions}: Interaction): CommandUser {
	return {
		guild: guildId, id: user.id, bot: user.bot, roles: rolesOf(member),
		admin: memberPermissions?.has(PermissionFlagsBits.Administrator) ?? false,
	};
}
const readServer = (chosen: string | null) => (
	chosen === null || chosen === ALL_SERVERS ? chosen : Number(chosen)
);

function readUse(interaction: ChatInputCommandInteraction): CommandUse {
	const {options} = interaction;
	const values = options.data.filter(({name}) => name !== SERVER).map(({name, value}) => [name, value]);
	return {
		name: interaction.commandName,
		user: readUser(interaction),
		// Anybody can take the nickname or display name of somebody else.
		userName: interaction.user.username,
		server: readServer(options.getString(SERVER)),
		values: Object.fromEntries(values),
	};
}

/** Who decides about the commands that people use. */
export interface CommandHandler {
	/** Whether a command of this Discord server is one of ours. Null for one that works on every server. */
	ours(name: string, guild: string | null): boolean;
	/** Returns the answer. */
	use(use: CommandUse): Promise<string>;
	/** What Discord offers while somebody types a value. */
	suggest(request: SuggestionRequest): readonly Suggestion[];
}

/** Answer somebody who uses a command of ours, or types a value. Only they see the answer, and it notifies nobody. */
export async function answerInteraction(interaction: Interaction, commands: CommandHandler): Promise<void> {
	// Another tool can use the same bot. Discord takes one answer, so its commands must be left alone.
	if (!(interaction.isChatInputCommand() || interaction.isAutocomplete())) { return; }
	const {commandName: name, options} = interaction;
	if (!commands.ours(name, interaction.commandGuildId)) { return; }
	if (interaction.isAutocomplete()) {
		const {name: parameter, value: text} = interaction.options.getFocused(true);
		const server = readServer(options.getString(SERVER));
		const suggestions = commands.suggest({name, user: readUser(interaction), server, parameter, text});
		try {
			await interaction.respond(suggestions);
		} catch (err) {
			// Too late. Discord asks again with the next letter.
			if ((err as {code?: unknown}).code !== RESTJSONErrorCodes.UnknownInteraction) { throw err; }
		}
		return;
	}
	// Discord waits three seconds for a first answer. A game can take longer.
	await interaction.deferReply({flags: MessageFlags.Ephemeral});
	await interaction.editReply({content: await commands.use(readUse(interaction)), allowedMentions: {parse: []}});
}
