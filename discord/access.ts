import {
	ApplicationFlags, ChannelType, OverwriteType, PermissionFlagsBits, RESTJSONErrorCodes, Routes, type APIGuild,
	type APIGuildMember, type APIThreadChannel,
} from "discord.js";
import {parseChannelSetting, type ChannelId} from "../lib/channels.js";
import type {Diagnostic} from "../lib/diagnostics.js";
import type {ChannelEntry, ChannelKind, ChannelPlace, CheckVerdict, ServerEntry} from "../index.js";

// What the bot may do in a channel, asked of Discord before anything is sent there.
//
// A channel that does not exist, that the bot cannot see or cannot write to is known at
// startup and after every channel change, with the reason, instead of being found out
// from a failed send.
//

/** The part of the REST client that is used here. */
export interface RestReader {
	get(route: `/${string}`, options?: {query?: URLSearchParams, signal?: AbortSignal}): Promise<unknown>;
}

/** What was found out about one channel. No problems means the bot can read and send there. */
export interface ChannelAccess {
	readonly canEmbed?: boolean;
	readonly canAttach?: boolean;
	/** `#name in Server`, or the ID when Discord would not say. */
	readonly label: string;
	readonly problems: readonly string[];
	/** The parts of the label, when Discord said them. */
	readonly place?: ChannelPlace;
	/** The problem in a word or two, for beside a field. */
	readonly brief?: string;
	/** Discord could not be asked, so the problem is not the channel's. */
	readonly unasked?: true;
}

export interface Member {
	readonly userId: string;
	readonly roleIds: readonly string[];
}

/** The part of a Discord server that decides permissions. Discord's own guild object fits. */
export interface GuildPermissions {
	readonly id: string;
	readonly owner_id: string;
	readonly roles: readonly {readonly id: string, readonly permissions: string}[];
}

/** A channel's exception to the server's permissions, for one role or one member. */
export interface Overwrite {
	readonly id: string;
	readonly type: OverwriteType;
	readonly allow: string;
	readonly deny: string;
}

/** The fields of a Discord channel object that are read here. Which exist depends on its type. */
interface ChannelObject {
	readonly type: ChannelType;
	readonly name?: string | null;
	readonly guild_id?: string;
	readonly parent_id?: string | null;
	readonly permission_overwrites?: readonly Overwrite[];
}

/** A channel as a server lists it. A category is listed as a channel too. */
export interface ListedChannel {
	readonly id: string;
	readonly type: ChannelType;
	readonly name?: string | null;
	readonly position?: number;
	readonly parent_id?: string | null;
	readonly permission_overwrites?: readonly Overwrite[];
}

interface GuildContext {
	readonly guild: APIGuild;
	readonly member: Member;
}

const EVERY_PERMISSION = ~0n;

const MESSAGE_CHANNELS: ReadonlyMap<ChannelType, ChannelKind> = new Map([
	[ChannelType.GuildText, "text"],
	[ChannelType.GuildAnnouncement, "announcement"],
	[ChannelType.GuildVoice, "voice"],
	[ChannelType.GuildStageVoice, "stage"],
]);

const THREADS: ReadonlySet<ChannelType> = new Set([
	ChannelType.PublicThread,
	ChannelType.PrivateThread,
	ChannelType.AnnouncementThread,
]);

// Discord's answers that say the channel itself is the problem. It stays the problem
// for every line, so these are worth one clear line and not a stack trace each.
const CHANNEL_FAILURES: Partial<Record<number, {readonly problem: string, readonly brief: string}>> = {
	[RESTJSONErrorCodes.UnknownChannel]: {problem: "it does not exist", brief: "doesn't exist"},
	[RESTJSONErrorCodes.MissingAccess]: {
		problem: "the bot cannot see it: it is not in that server, or lacks View Channel there",
		brief: "no access",
	},
	[RESTJSONErrorCodes.MissingPermissions]: {
		problem: "the bot is not allowed to send messages in it",
		brief: "can't send",
	},
};

function errorCode(err: unknown): number | null {
	try {
		const code = typeof err === "object" && err && "code" in err ? err.code : null;
		return typeof code === "number" ? code : null;
	} catch {
		return null;
	}
}

/** The numbers of a refusal, or an empty text. Discord's message can repeat what was sent, so it is left out. */
export function refusalCodes(err: unknown): string {
	// A timeout has a number as its code too, but no status.
	try {
		const status = err instanceof Error && "status" in err ? err.status : undefined;
		if (typeof status !== "number") { return ""; }
		const code = errorCode(err);
		return `HTTP ${status}${code === null ? "" : `, Discord code ${code}`}`;
	} catch {
		return "";
	}
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Why Discord refused a channel, when the reason is the channel. Null for anything else. */
export function channelFailure(err: unknown): string | null {
	const code = errorCode(err);
	return code === null ? null : CHANNEL_FAILURES[code]?.problem ?? null;
}

const has = (permissions: bigint, flag: bigint) => (permissions & flag) === flag;

/**
 * What a member may do in a channel: the permissions of its roles, then the channel's
 * overwrites for everyone, for its roles and for the member itself, in Discord's order.
 */
export function effectivePermissions(
	guild: GuildPermissions,
	member: Member,
	overwrites: readonly Overwrite[],
): bigint {
	if (guild.owner_id === member.userId) { return EVERY_PERMISSION; }

	// The @everyone role has the ID of the server.
	const held = new Set([guild.id, ...member.roleIds]);

	let permissions = 0n;
	for (const role of guild.roles) {
		if (held.has(role.id)) { permissions |= BigInt(role.permissions); }
	}

	if (has(permissions, PermissionFlagsBits.Administrator)) { return EVERY_PERMISSION; }

	const apply = (matching: readonly Overwrite[]) => {
		let allow = 0n;
		let deny = 0n;

		for (const overwrite of matching) {
			allow |= BigInt(overwrite.allow);
			deny |= BigInt(overwrite.deny);
		}

		permissions = (permissions & ~deny) | allow;
	};

	const roles = overwrites.filter(overwrite => overwrite.type === OverwriteType.Role);
	apply(roles.filter(overwrite => overwrite.id === guild.id));
	apply(roles.filter(overwrite => overwrite.id !== guild.id && held.has(overwrite.id)));
	apply(overwrites.filter(overwrite => (
		overwrite.type === OverwriteType.Member && overwrite.id === member.userId
	)));

	return permissions;
}

/** Asks Discord about channels on behalf of the bot. It remembers the servers it read, so do not keep one for long. */
export class ChannelInspector {
	private readonly guilds = new Map<string, Promise<GuildContext>>();

	constructor(
		private readonly rest: RestReader,
		private readonly botUserId: string,
	) {}

	async inspect(channelId: ChannelId): Promise<ChannelAccess> {
		try {
			return await this.read(channelId);
		} catch (err) {
			const failure = CHANNEL_FAILURES[errorCode(err) ?? -1];
			if (failure) { return {label: channelId, problems: [failure.problem], brief: failure.brief}; }

			// Discord's answer to a number that cannot be an ID of anything, such as one that is
			// too large. It is about the ID, so asking again gives the same answer.
			const status = (err as {status?: unknown} | null)?.status;
			if (status === 400 || status === 404) {
				return {
					label: channelId,
					problems: [`Discord does not know it as a channel (${errorMessage(err)})`],
					brief: status === 404 ? "doesn't exist" : "invalid",
				};
			}

			return {
				label: channelId,
				problems: [`Discord could not be asked about it (${errorMessage(err)})`],
				unasked: true,
			};
		}
	}

	private async read(channelId: ChannelId): Promise<ChannelAccess> {
		const channel = await this.rest.get(Routes.channel(channelId)) as ChannelObject;
		if (!channel.guild_id) {
			return {
				label: channelId,
				problems: ["it is a direct message, not a channel in a server"],
				brief: "not in a server",
			};
		}

		const {guild, member} = await this.guildContext(channel.guild_id);
		const place: ChannelPlace = {
			channelName: channel.name ?? channelId,
			kind: THREADS.has(channel.type) ? "thread" : MESSAGE_CHANNELS.get(channel.type),
			guildId: guild.id,
			guildName: guild.name,
			guildIcon: guild.icon ?? null,
		};
		const label = `#${place.channelName} in ${place.guildName}`;
		const isThread = THREADS.has(channel.type);

		if (!isThread && !MESSAGE_CHANNELS.has(channel.type)) {
			return {
				label,
				place,
				problems: ["it is not a kind of channel that holds messages"],
				brief: "not a text channel",
			};
		}

		const permissions = effectivePermissions(guild, member, await this.overwritesOf(channel, isThread));
		const send = isThread
			? {flag: PermissionFlagsBits.SendMessagesInThreads, name: "Send Messages in Threads"}
			: {flag: PermissionFlagsBits.SendMessages, name: "Send Messages"};

		if (!has(permissions, PermissionFlagsBits.ViewChannel)) {
			return {
				label, place, brief: "no access",
				problems: ["the bot lacks View Channel there, so it can neither read nor send"],
			};
		}

		if (!has(permissions, send.flag)) {
			return {
				label, place, brief: "can't send",
				problems: [`the bot lacks ${send.name} there, so chat from the game cannot be posted`],
			};
		}

		return {
			label, place, problems: [],
			canEmbed: has(permissions, PermissionFlagsBits.EmbedLinks),
			canAttach: has(permissions, PermissionFlagsBits.AttachFiles),
		};
	}

	/** Active threads have a separate endpoint. A failed lookup must not hide ordinary channels. */
	async usableChannels(guildId: string): Promise<ChannelEntry[]> {
		const {guild, member} = await this.guildContext(guildId);
		const listed = await this.rest.get(Routes.guildChannels(guildId)) as ListedChannel[];
		const channels = usableChannels(listed, guild, member);
		const active = await this.rest.get(Routes.guildActiveThreads(guildId))
			.catch(() => null) as {threads: APIThreadChannel[], members?: {id?: string}[]} | null;
		if (!active?.threads) { return channels; }
		const parents = new Map(listed.map(channel => [channel.id, channel]));
		const joined = new Set(active.members?.map(item => item.id));
		const needed = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessagesInThreads;
		for (const thread of active.threads) {
			if (!THREADS.has(thread.type) || thread.guild_id !== guildId || thread.thread_metadata?.archived) {
				continue;
			}
			if (thread.type === ChannelType.PrivateThread && !thread.member && !joined.has(thread.id)) { continue; }
			const parent = thread.parent_id && parents.get(thread.parent_id);
			if (!parent || !has(effectivePermissions(guild, member, parent.permission_overwrites ?? []), needed)) {
				continue;
			}
			channels.push({
				id: thread.id, name: thread.name ?? thread.id, kind: "thread",
				category: `Threads in #${parent.name ?? parent.id}`,
			});
		}
		return channels;
	}

	/** A thread has no overwrites of its own: the ones of its parent channel apply. */
	private async overwritesOf(channel: ChannelObject, isThread: boolean): Promise<readonly Overwrite[]> {
		if (!isThread || !channel.parent_id) { return channel.permission_overwrites ?? []; }

		const parent = await this.rest.get(Routes.channel(channel.parent_id)) as ChannelObject;
		return parent.permission_overwrites ?? [];
	}

	private guildContext(guildId: string): Promise<GuildContext> {
		let context = this.guilds.get(guildId);

		if (!context) {
			context = this.readGuild(guildId);
			this.guilds.set(guildId, context);
		}

		return context;
	}

	private async readGuild(guildId: string): Promise<GuildContext> {
		const [guild, member] = await Promise.all([
			this.rest.get(Routes.guild(guildId)) as Promise<APIGuild>,
			this.rest.get(Routes.guildMember(guildId, this.botUserId)) as Promise<APIGuildMember>,
		]);

		return {guild, member: {userId: this.botUserId, roleIds: member.roles}};
	}
}

const VOICE_CHANNELS: ReadonlySet<ChannelType> = new Set([ChannelType.GuildVoice, ChannelType.GuildStageVoice]);

/**
 * Of the channels a server lists, the ones that hold messages and that the member may read
 * and send in, in the order Discord shows them: the ones under no category first, then each
 * category, with text channels above voice channels.
 */
export function usableChannels(
	listed: readonly ListedChannel[],
	guild: GuildPermissions,
	member: Member,
): ChannelEntry[] {
	const categories = new Map(
		listed.filter(channel => channel.type === ChannelType.GuildCategory).map(channel => [channel.id, channel]),
	);
	const needed = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages;

	const order = (channel: ListedChannel) => {
		const category = channel.parent_id ? categories.get(channel.parent_id) : undefined;
		return [
			category ? 1 : 0,
			category?.position ?? 0,
			VOICE_CHANNELS.has(channel.type) ? 1 : 0,
			channel.position ?? 0,
		];
	};
	const compare = (a: ListedChannel, b: ListedChannel) => {
		const [first, second] = [order(a), order(b)];
		for (let index = 0; index < first.length; index++) {
			if (first[index] !== second[index]) { return first[index] - second[index]; }
		}
		return a.id.localeCompare(b.id);
	};

	return listed
		.filter(channel => MESSAGE_CHANNELS.has(channel.type))
		.filter(channel => has(effectivePermissions(guild, member, channel.permission_overwrites ?? []), needed))
		.sort(compare)
		.map(channel => ({
			id: channel.id,
			name: channel.name ?? channel.id,
			kind: MESSAGE_CHANNELS.get(channel.type),
			category: (channel.parent_id ? categories.get(channel.parent_id)?.name : null) ?? null,
		}));
}

interface ListedServer {
	readonly id: string;
	readonly name: string;
	readonly icon?: string | null;
}

// Discord gives the servers of a bot 200 at a time.
const SERVER_PAGE = 200;
const SERVER_PAGES = 5;

/** The servers the bot is in, by name. A bot in more than a thousand is shown the first thousand. */
export async function listServers(rest: RestReader): Promise<ServerEntry[]> {
	const servers: ServerEntry[] = [];
	let after: string | null = null;

	for (let page = 0; page < SERVER_PAGES; page++) {
		const query = new URLSearchParams({limit: String(SERVER_PAGE)});
		if (after !== null) { query.set("after", after); }

		const batch = await rest.get(Routes.userGuilds(), {query}) as ListedServer[];
		for (const {id, name, icon} of batch) { servers.push({id, name, icon: icon ?? null}); }

		if (batch.length < SERVER_PAGE) { break; }
		after = batch[batch.length - 1].id;
	}

	return servers.sort((a, b) => a.name.localeCompare(b.name));
}

/** The log line for one channel: what it is, whether it works, why not, and who depends on it. */
export function describeAccess(channelId: ChannelId, access: ChannelAccess, usedBy: readonly string[]): Diagnostic {
	const channel = access.label === channelId ? channelId : `${access.label} (${channelId})`;
	const users = usedBy.join(", ");

	if (access.problems.length === 0) {
		return {level: "verbose", text: `Discord channel ${channel}: the bot can read and send. Used by ${users}.`};
	}

	return {
		level: "warn",
		text: `Discord channel ${channel} cannot be used: ${access.problems.join("; ")}.` +
			` Nothing is relayed for ${users} until that is fixed.`,
	};
}

/**
 * Whether the bot may read what people write, which Discord to game needs. Null when
 * Discord would not say.
 */
export async function hasMessageContentIntent(rest: RestReader): Promise<boolean | null> {
	try {
		const application = await rest.get("/applications/@me");
		if (typeof application !== "object" || application === null || !("flags" in application)) { return null; }

		const {flags} = application;
		if (typeof flags !== "number") { return null; }

		const granted = ApplicationFlags.GatewayMessageContent | ApplicationFlags.GatewayMessageContentLimited;
		return (flags & granted) !== 0;
	} catch {
		return null;
	}
}

/** What a check of one channel found, for whoever asked from the dashboard. */
export interface ChannelCheck {
	/** `ok` when the bot can read and send there. */
	readonly verdict: CheckVerdict;
	/** Why it was refused, in a word or two. Null unless `refused`. */
	readonly brief: string | null;
	/** `#channel in Server`, or null when Discord would not say. */
	readonly label: string | null;
	readonly problems: readonly string[];
	/** The parts of `label`, or null when Discord would not say. */
	readonly place: ChannelPlace | null;
}

/** The bot's connection to Discord, as a check needs it. */
export interface ChannelProbe {
	readonly inspector: ChannelInspector;
}

/**
 * Check a channel as it was typed: that it is a channel ID, that Discord knows it and that the
 * bot may read and send there, going by the permissions Discord reports. Nothing is posted.
 */
export async function checkChannel(raw: unknown, probe: ChannelProbe | null): Promise<ChannelCheck> {
	const invalid = (problem: string): ChannelCheck => (
		{verdict: "refused", brief: "invalid", label: null, problems: [problem], place: null}
	);

	const setting = parseChannelSetting(raw);
	if (setting.kind === "unset") { return invalid("no channel ID is entered"); }
	if (setting.kind === "off") { return invalid('"off" relays nothing, so there is no channel to check'); }
	if (setting.kind === "invalid") { return invalid(`the value ${setting.problem}`); }
	if (!probe) {
		return {
			verdict: "unchecked", brief: null, label: null, place: null,
			problems: ["the bot is not connected to Discord"],
		};
	}

	const access = await probe.inspector.inspect(setting.id);
	const label = access.label === setting.id ? null : access.label;
	const place = access.place ?? null;
	if (access.unasked) { return {verdict: "unchecked", brief: null, label, problems: access.problems, place}; }
	if (access.problems.length > 0) {
		return {verdict: "refused", brief: access.brief ?? "can't be used", label, problems: access.problems, place};
	}
	return {verdict: "ok", brief: null, label, problems: [], place};
}
