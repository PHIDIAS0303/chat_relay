import {
	ApplicationCommandOptionType, MessageFlags, PermissionFlagsBits, Routes,
	type ChatInputCommandInteraction, type Interaction,
} from "discord.js";
import {ALL_SERVERS, type CommandUse} from "../lib/commandDesk.js";
import {valuesOf, type CommandValue, type DiscordCommand} from "../lib/discordCommands.js";

const VALUE_OPTIONS = {
	player: {
		type: ApplicationCommandOptionType.String, name: "player", description: "The name of a player",
		required: true, max_length: 60,
	},
	number: {
		type: ApplicationCommandOptionType.Integer, name: "number", description: "A whole number", required: true,
	},
} as const satisfies Record<CommandValue, object>;

/**
 * A command as Discord takes it. Only Discord admins see a new one, until one of them shows it to a role in
 * Server Settings. That decides who sees it. Who may use it is checked here, each time.
 */
export function registration(name: string, command: DiscordCommand, serverNames: ReadonlyMap<number, string>) {
	const choices = command.servers.filter(id => serverNames.has(id))
		.map(id => ({name: serverNames.get(id)!.slice(0, 100), value: String(id)}));
	if (command.allServers) { choices.push({name: "All servers", value: ALL_SERVERS}); }
	const server = {
		type: ApplicationCommandOptionType.String, name: "server", description: "Where to run it",
		required: true, choices,
	} as const;
	const values = valuesOf(command).map(value => VALUE_OPTIONS[value]);
	return {
		name, description: command.description, default_member_permissions: "0",
		options: [...command.servers.length > 1 ? [server] : [], ...values],
	};
}
export type Registration = ReturnType<typeof registration>;

/** The part of the REST client that is used here. discord.js's own fits. */
export interface CommandRest {
	get(route: `/${string}`, options: {signal: AbortSignal}): Promise<unknown>;
	post(route: `/${string}`, options: {body: unknown, signal: AbortSignal}): Promise<unknown>;
	delete(route: `/${string}`, options: {signal: AbortSignal}): Promise<unknown>;
}

/**
 * Add or replace these commands on a Discord server, and delete the removed ones by name. The bot can have commands
 * from another tool there. Those stay.
 */
export async function syncCommands(
	rest: CommandRest, application: string, guild: string,
	wanted: readonly Registration[], removed: readonly string[], signal: AbortSignal,
): Promise<void> {
	const route = Routes.applicationGuildCommands(application, guild);
	for (const body of wanted) { await rest.post(route, {body, signal}); }
	if (!removed.length) { return; }
	const existing = await rest.get(route, {signal}) as {id: string, name: string}[];
	for (const {id, name} of existing) {
		// Somebody can have added it again by the time a late list arrives.
		signal.throwIfAborted();
		if (removed.includes(name)) {
			await rest.delete(Routes.applicationGuildCommand(application, guild, id), {signal});
		}
	}
}

/** The roles somebody has now. Discord sends a list when discord.js does not know the server. */
function rolesOf(member: Interaction["member"]): string[] {
	if (!member) { return []; }
	return Array.isArray(member.roles) ? member.roles : [...member.roles.cache.keys()];
}

function readUse(interaction: ChatInputCommandInteraction): CommandUse {
	const {user, member, options} = interaction;
	const server = options.getString("server");
	const player = options.getString("player");
	const number = options.getInteger("number");
	return {
		name: interaction.commandName,
		user: {
			guild: interaction.guildId, id: user.id, bot: user.bot, roles: rolesOf(member),
			admin: interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ?? false,
		},
		userName: (member && ("displayName" in member ? member.displayName : member.nick)) || user.username,
		server: server === null || server === ALL_SERVERS ? server : Number(server),
		values: {...player === null ? {} : {player}, ...number === null ? {} : {number}},
	};
}

/** Who decides about the commands that people use. */
export interface CommandHandler {
	/** Whether a command of this Discord server is one of ours. Null for one that works on every server. */
	ours(name: string, guild: string | null): boolean;
	/** Returns the answer. */
	use(use: CommandUse): Promise<string>;
}

/** Answer somebody who used a command of ours. Only they see the answer, and it notifies nobody. */
export async function answerInteraction(interaction: Interaction, commands: CommandHandler): Promise<void> {
	// Another tool can use the same bot. Discord takes one answer, so its commands must be left alone.
	if (!interaction.isChatInputCommand() || !commands.ours(interaction.commandName, interaction.commandGuildId)) {
		return;
	}
	// Discord waits three seconds for a first answer. A game can take longer.
	await interaction.deferReply({flags: MessageFlags.Ephemeral});
	await interaction.editReply({content: await commands.use(readUse(interaction)), allowedMentions: {parse: []}});
}
