import {ApplicationCommandOptionType, MessageFlags, Routes, type Interaction} from "discord.js";
import type {CommandUse} from "../lib/commandDesk.js";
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
	get(route: `/${string}`): Promise<unknown>;
	post(route: `/${string}`, options: {body: unknown}): Promise<unknown>;
	delete(route: `/${string}`): Promise<unknown>;
}

/**
 * Add or replace these commands on a Discord server, and delete the removed ones by name. The bot can have commands
 * from another tool there. Those stay.
 */
export async function syncCommands(
	rest: CommandRest, application: string, guild: string,
	wanted: readonly Registration[], removed: readonly string[],
): Promise<void> {
	for (const body of wanted) { await rest.post(Routes.applicationGuildCommands(application, guild), {body}); }
	if (!removed.length) { return; }
	const route = Routes.applicationGuildCommands(application, guild);
	const existing = await rest.get(route) as {id: string, name: string}[];
	for (const {id, name} of existing) {
		if (removed.includes(name)) { await rest.delete(Routes.applicationGuildCommand(application, guild, id)); }
	}
}

/** The roles somebody has now. Discord sends a list when discord.js does not know the server. */
function rolesOf(member: Interaction["member"]): string[] {
	if (!member) { return []; }
	return Array.isArray(member.roles) ? member.roles : [...member.roles.cache.keys()];
}

function readUse(interaction: Interaction): CommandUse | null {
	if (!interaction.isChatInputCommand()) { return null; }
	const {user, member, options} = interaction;
	const server = options.getString("server");
	const player = options.getString("player");
	const number = options.getInteger("number");
	return {
		name: interaction.commandName,
		user: {guild: interaction.guildId, id: user.id, bot: user.bot, roles: rolesOf(member)},
		userName: (member && ("displayName" in member ? member.displayName : member.nick)) || user.username,
		server: server === null ? null : Number(server),
		values: {...player === null ? {} : {player}, ...number === null ? {} : {number}},
	};
}

/** Answer somebody who used a command. Only they see the answer, and it notifies nobody. */
export async function answerInteraction(
	interaction: Interaction, desk: (use: CommandUse) => Promise<string>,
): Promise<void> {
	const use = readUse(interaction);
	if (!use || !interaction.isChatInputCommand()) { return; }
	// Discord waits three seconds for a first answer. A game can take longer.
	await interaction.deferReply({flags: MessageFlags.Ephemeral});
	await interaction.editReply({content: await desk(use), allowedMentions: {parse: []}});
}
