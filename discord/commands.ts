import {
	ApplicationCommandOptionType, ApplicationCommandType, MessageFlags, PermissionFlagsBits, RESTJSONErrorCodes, Routes,
	type ChatInputCommandInteraction, type Interaction,
} from "discord.js";
import {ALL_SERVERS, type CommandUse, type Suggestion, type SuggestionRequest} from "../lib/commandDesk.js";
import {
	SERVER, type CommandParameter, type CommandRemoval, type CommandUser, type DiscordCommand,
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

/** The part of the REST client that is used here. discord.js's own fits. */
export interface CommandRest {
	get(route: `/${string}`, options: {signal: AbortSignal}): Promise<unknown>;
	post(route: `/${string}`, options: {body: unknown, signal: AbortSignal}): Promise<unknown>;
	delete(route: `/${string}`, options: {signal: AbortSignal}): Promise<unknown>;
}

/** What people can type there after a slash. The menus of people and messages have names of their own. */
export async function listCommands(rest: CommandRest, application: string, guild: string, signal: AbortSignal) {
	const all = await rest.get(Routes.applicationGuildCommands(application, guild), {signal}) as {
		id: string, name: string, description: string, type: ApplicationCommandType,
	}[];
	return all.filter(({type}) => type === ApplicationCommandType.ChatInput);
}

/**
 * Add or replace these commands on a Discord server, and delete the removed ones by name. The bot can have commands
 * from another tool there. Those stay.
 */
export async function syncCommands(
	rest: CommandRest, application: string, guild: string,
	wanted: readonly Registration[], removed: readonly CommandRemoval[], signal: AbortSignal,
): Promise<void> {
	const route = Routes.applicationGuildCommands(application, guild);
	for (const body of wanted) {
		signal.throwIfAborted();
		await rest.post(route, {body, signal});
	}
	if (!removed.length) { return; }
	for (const {id, name, description} of await listCommands(rest, application, guild, signal)) {
		// Somebody can have added it again by the time a late list arrives.
		signal.throwIfAborted();
		const match = removed.find(row => (typeof row === "string" ? row : row.name) === name);
		if (match !== undefined) {
			if (typeof match !== "string" && match.description.trim() !== description.trim()) {
				throw new Error("A different command now has this name");
			}
			await rest.delete(Routes.applicationGuildCommand(application, guild, id), {signal});
		}
	}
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
