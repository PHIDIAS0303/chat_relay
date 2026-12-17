import {
	Client, EmbedBuilder, GatewayIntentBits, REST, RESTJSONErrorCodes, Routes, type Message, type RawFile,
	ApplicationFlags, ChannelType, OverwriteType, PermissionFlagsBits, type APIGuild, type APIGuildMember
} from "discord.js";
import {
	BotStatus, type Achievement, ChannelEntry, ChannelKind, ChannelPlace,
	type InboundState, ServerEntry, CheckVerdict
} from "../index.js";
import {escapeMarkup} from "./markup.js";
import {isDiscordId, parseChannelSetting, type ChannelId} from "./channels.js";
import {Diagnostic, stackOf} from "./diagnostics.js";
import {
	ChannelInspector, channelFailure, checkChannel, hasMessageContentIntent, listServers,
	type ChannelAccess, type ChannelCheck, type RestReader,
} from "./access.js";
import {} from "../lib/invites.js";
import {checkInvite, type InviteCheck, parseInviteSetting, type InviteCode} from "./invites.js";

// The plugin's connection to Discord, and the only place that holds one.
//
// Sending (Factorio -> Discord) and everything the dashboard asks talk to the REST API
// directly: no socket, no intents. Receiving (Discord -> Factorio) needs messageCreate, so it
// owns a real gateway Client. Both are built from the same token and dropped together by
// `connect`, so a token rotation can't leave one half running on the old credential.
//
// Nothing is queued here: the relay (relay.ts) runs `connect` and `listen` one at a time. Nothing
// is tried again here either: `listen` says when the gateway could not be opened, and
// `onGatewayLost` when an open one is gone for good, and the relay decides when to ask again.
//

// Discord's hard limit is 2000; keep headroom for future decoration.
export const MAX_MESSAGE_LENGTH = 1950;

// Only break on a word boundary if it gets us at least this far into the window.
const MIN_WORD_BREAK_FILL = 0.5;

// What Discord reads as a heading, a quote or a list, and only where a line starts.
const LINE_START_MARK = /^[#>*-]/;
const LINE_START_NUMBER = /^(\d+)\./;

/**
 * A chunk that continues a line, written so that Discord shows it as it is. It is sent as a
 * message of its own, so what was in the middle of the line is now where a line starts.
 */
function continued(chunk: string): string {
	return LINE_START_MARK.test(chunk) ? `\\${chunk}` : chunk.replace(LINE_START_NUMBER, "$1\\.");
}

/**
 * Split `text` into chunks of at most `limit` code points, preferring word boundaries. A
 * backslash stays with the character it escapes, and a chunk that continues a line starts
 * nothing that Discord reads at the start of one.
 */
export function splitMessage(text: string, limit: number): string[] {
	if (text.length <= limit) {
		return text.length === 0 ? [] : [text];
	}

	// Array.from, not slice, so we never cut a surrogate pair in half.
	const chars = Array.from(text);
	const chunks: string[] = [];
	let offset = 0;
	// Whether the chunk before this one ended where the line did.
	let lineStart = true;

	while (offset < chars.length) {
		// A chunk that continues a line may get a backslash in front, which needs its place.
		let end = Math.min(offset + (lineStart ? limit : limit - 1), chars.length);
		let atNewline = false;

		if (end < chars.length) {
			const window = chars.slice(offset, end);
			let newline = -1;
			let space = -1;

			for (let i = window.length - 1; i > 0; i--) {
				if (window[i] === "\n") {
					newline = i;
					break;
				}

				if (space === -1 && window[i] === " ") {
					space = i;
				}
			}

			const cut = newline > 0 ? newline : space;
			if (cut >= window.length * MIN_WORD_BREAK_FILL) {
				end = offset + cut;
				atNewline = cut === newline;
			} else {
				// Cut inside a word. A backslash that would end the chunk escapes the character
				// after it, so the two go to the next chunk together.
				let backslashes = 0;
				while (end - 1 - backslashes > offset && chars[end - 1 - backslashes] === "\\") { backslashes += 1; }
				if (backslashes % 2 === 1 && end - 1 > offset) { end -= 1; }
			}
		}

		const chunk = chars.slice(offset, end).join("").trim();
		chunks.push(lineStart ? chunk : continued(chunk));
		lineStart = atNewline;
		offset = end;

		// Skip the whitespace we broke on so it doesn't open the next chunk.
		while (offset < chars.length && /\s/.test(chars[offset])) {
			offset += 1;
		}
	}

	return chunks.filter(chunk => chunk.length > 0);
}

/** Where the bot writes its log lines. The controller's logger fits. */
export interface BotLogger {
	info(message: string): unknown;
	warn(message: string): unknown;
	error(message: string): unknown;
}

/** What somebody wrote in a channel of a server. Lines by bots, and empty ones, never get here. */
export interface DiscordMessage {
	readonly channelId: string;
	/** The author's name in that server. */
	readonly authorName: string;
	readonly content: string;
}

/**
 * What is posted to a channel for one piece of a line. Nobody is notified by it: a player who
 * types `@everyone` in the game does not ping the channel.
 */
export function messageBody(content: string): {content: string, allowed_mentions: {parse: []}} {
	// `allowed_mentions` is the REST API's own name for it. Sent as `allowedMentions`, Discord ignores it.
	return {content, allowed_mentions: {parse: []}};
}

/** What a message from Discord is to the relay, or null when it is not a line somebody wrote in a server. */
export function readMessage(message: Message): DiscordMessage | null {
	// The loop guard. Our own outbound posts are authored by the bot, as are
	// webhooks and other bots, so Factorio -> Discord -> Factorio dies here.
	if (message.author.bot) { return null; }

	// DMs and group DMs have no instance behind them.
	if (!message.inGuild()) { return null; }

	// What Discord writes itself, such as the line for a new thread, which holds its name.
	if (message.system) { return null; }

	if (!message.content) { return null; }

	return {
		channelId: message.channelId,
		authorName: message.member?.displayName ?? message.author.username,
		// With the names of the people, roles and channels that are mentioned, not their IDs.
		content: message.cleanContent,
	};
}

/** How sending one line went. A long line is sent in pieces. */
export interface SendOutcome {
	/** How many pieces Discord took. */
	readonly sent: number;
	/**
	 * Why the rest was not sent. `refused`: the channel is the problem, and stays the problem
	 * for every line. `failed`: anything else.
	 */
	readonly stopped?:
		| {readonly kind: "refused", readonly reason: string}
		| {readonly kind: "failed", readonly error: unknown};
}

/** The part of the REST client that is used here. discord.js's own fits. */
export interface RestClient extends RestReader {
	post(route: `/${string}`, options: {body: unknown, files?: RawFile[]}): Promise<unknown>;
}

function achievementPost(content: string, card: Achievement, attach: boolean) {
	const embed = new EmbedBuilder().setTitle(escapeMarkup(card.title).slice(0, 256)).setColor(0xf0b742);
	if (card.description) { embed.setDescription(escapeMarkup(card.description)); }
	const files: RawFile[] = [];
	if (attach && card.icon?.startsWith("iVBORw0KGgo")) {
		files.push({name: "achievement.png", data: Buffer.from(card.icon, "base64"), contentType: "image/png"});
		embed.setThumbnail("attachment://achievement.png");
	}
	return {body: {...messageBody(content), embeds: [embed.toJSON()]}, files};
}

function achievementText(content: string, card: Achievement) {
	const suffix = content.endsWith(" -test") ? " -test" : "";
	return `${content.slice(0, content.length - suffix.length)} — ${escapeMarkup(card.title)}${suffix}`;
}

async function postCard(
	discord: RestClient, route: `/${string}`, chunk: string, card: Achievement, access: ChannelAccess,
) {
	try {
		await discord.post(route, achievementPost(chunk, card, Boolean(access.canAttach)));
	} catch (err) {
		// Only retry a definite permission rejection. A timeout might have delivered the card.
		if ((err as {code?: number})?.code !== RESTJSONErrorCodes.MissingPermissions) { throw err; }
		await discord.post(route, {body: messageBody(achievementText(chunk, card))});
	}
}

/** The part of a gateway client that is used here. discord.js's own fits. */
export interface GatewayClient {
	on(event: "messageCreate", listener: (message: Message) => void): unknown;
	on(event: "error", listener: (err: Error) => void): unknown;
	/** discord.js says this when the connection is gone and it will not open it again. */
	on(event: "shardDisconnect", listener: () => void): unknown;
	login(token: string): Promise<unknown>;
	destroy(): Promise<unknown>;
}

/** Where the bot gets its two connections from. The tests hand it ones that do not reach Discord. */
export interface DiscordConnections {
	rest(token: string): RestClient;
	gateway(): GatewayClient;
}

const DISCORD_JS: DiscordConnections = {
	rest: token => new REST({version: "10"}).setToken(token),
	gateway: () => new Client({intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.MessageContent,
	]}),
};

export class DiscordBot {
	private rest: RestClient | null = null;
	private client: GatewayClient | null = null;
	private token: string | null = null;
	private botUserId: string | null = null;
	private closed = false;
	// Whether `listen` was last asked to receive, and whether a gateway is being opened for it.
	private wanted = false;
	private opening = false;
	private refreshingIntent: Promise<boolean> | null = null;
	// What the dashboard is told about the connection. It is `connecting` from the moment a
	// token is stored, so whoever asks right after saving one is not told about the old token.
	private current = new BotStatus("connecting", null, null);

	constructor(
		private readonly logger: BotLogger,
		/** Called for each line written in a server while the bot is listening. */
		private readonly onMessage: (message: DiscordMessage) => Promise<void>,
		/** Called when an open gateway is gone and discord.js will not open it again. */
		private readonly onGatewayLost: () => void = () => {},
		private readonly discord: DiscordConnections = DISCORD_JS,
	) {}

	get status(): BotStatus {
		const {state, name, readsMessages, userId, avatar} = this.current;
		return new BotStatus(state, name, readsMessages, userId, avatar, this.inbound);
	}

	/** Whether what is written in Discord arrives here right now. */
	private get inbound(): InboundState {
		if (this.current.state !== "connected" || !this.wanted) { return "off"; }
		if (this.client) { return "listening"; }
		return this.opening ? "connecting" : "down";
	}

	/** A new token is stored and has not been tried yet. */
	markConnecting(): void {
		this.current = new BotStatus("connecting", null, null);
	}

	/**
	 * Drop the connection there is and make one with this token. True when Discord took the
	 * token: the bot can then send and answer, and `listen` decides whether it also receives.
	 */
	async connect(token: string | undefined): Promise<boolean> {
		// Drop both halves first: the old REST client holds the previous token, and
		// the old gateway is logged in with it.
		this.rest = null;
		this.token = null;
		this.botUserId = null;
		this.wanted = false;
		await this.closeGateway();

		if (!token) {
			this.current = new BotStatus("no_token", null, null);
			this.logger.error("[Chat Relay] Discord bot token not configured.");
			return false;
		}

		const newRest = this.discord.rest(token);

		let userId: string;
		let botName: string;
		let botAvatar: string | null;
		try {
			// Fail fast at startup instead of silently on the first chat line.
			const me = await newRest.get(Routes.user("@me")) as {id: string, username: string, avatar?: string | null};
			this.logger.info(`[Chat Relay] Authenticated with Discord as ${me.username} (${me.id}).`);
			userId = me.id;
			botName = me.username;
			botAvatar = me.avatar ?? null;
		} catch (err) {
			// 401 is Discord's answer to a token it does not know. Anything else says nothing
			// about the token.
			const refused = (err as {status?: unknown} | null)?.status === 401;
			this.current = new BotStatus(refused ? "refused" : "unreachable", null, null);
			const what = refused ? "Discord token rejected" : "Discord could not be reached";
			this.logger.error(`[Chat Relay] ${what}:\n${stackOf(err)}`);
			return false;
		}

		this.botUserId = userId;
		if (this.closed) { return false; }

		this.rest = newRest;
		this.token = token;

		// Without it the gateway refuses the login, with an error that does not say what to do.
		const readsMessages = await hasMessageContentIntent(newRest);
		this.current = new BotStatus("connected", botName, readsMessages, userId, botAvatar);
		if (readsMessages === false) {
			this.logger.warn(
				"[Chat Relay] The bot does not have the Message Content intent. Enable it on the Bot page of" +
				" the Discord Developer Portal; until then nothing written in Discord reaches the game.",
			);
		}

		return true;
	}

	/**
	 * Ask Discord again whether the bot has the Message Content intent, while it is connected
	 * without it: the intent is turned on in the Developer Portal, which tells nobody. True when
	 * the bot has it now, and `listen` can open what the missing intent kept closed.
	 */
	refreshIntent(): Promise<boolean> {
		this.refreshingIntent ??= this.readIntentAgain().finally(() => { this.refreshingIntent = null; });
		return this.refreshingIntent;
	}

	private async readIntentAgain(): Promise<boolean> {
		const discord = this.rest;
		const before = this.current;
		if (!discord || this.closed || before.state !== "connected" || before.readsMessages !== false) { return false; }

		const readsMessages = await hasMessageContentIntent(discord);
		// Another token may have been stored while Discord was asked.
		if (readsMessages !== true || this.rest !== discord || this.current !== before) { return false; }

		this.current = new BotStatus("connected", before.name, true, before.userId, before.avatar);
		this.logger.info("[Chat Relay] The bot now has the Message Content intent.");
		return true;
	}

	/**
	 * Receive what is written in Discord, or stop receiving. Sending does not depend on it. False
	 * when the gateway was wanted and could not be opened: asking again later may open it.
	 */
	async listen(wanted: boolean): Promise<boolean> {
		this.wanted = wanted;
		if (wanted) { return this.openGateway(); }

		await this.closeGateway();
		return true;
	}

	/** Post one line to a channel. Nothing is sent while the bot is not connected. */
	async send(channelId: ChannelId, message: string, achievement?: Achievement): Promise<SendOutcome> {
		// Not configured, or the token was rejected. connect() already logged it.
		const discord = this.rest;
		if (this.closed || !discord) { return {sent: 0}; }

		// trim() here also means an empty chat line produces zero chunks rather than
		// a 50006 'cannot send an empty message' from Discord.
		const access = achievement && await this.inspector()?.(channelId);
		if (this.closed || this.rest !== discord) { return {sent: 0}; }
		const text = achievement && !access?.canEmbed ? achievementText(message, achievement) : message;
		const chunks = splitMessage(text.trim(), MAX_MESSAGE_LENGTH);
		let sent = 0;

		for (const chunk of chunks) {
			try {
				// discord.js REST handles rate limits (429) and retries for us.
				const route = Routes.channelMessages(channelId);
				if (achievement && access?.canEmbed && sent === 0) {
					await postCard(discord, route, chunk, achievement, access);
				} else {
					await discord.post(route, {body: messageBody(chunk)});
				}
				sent += 1;
			} catch (err) {
				// Don't keep hammering a channel that just rejected us.
				const reason = channelFailure(err);
				return {sent, stopped: reason ? {kind: "refused", reason} : {kind: "failed", error: err}};
			}
		}

		return {sent};
	}

	/**
	 * What the bot may do in a channel, for a run of channels: what is read about a server is
	 * read once per run. Null while the bot is not connected.
	 */
	inspector(): ((channelId: ChannelId) => Promise<ChannelAccess>) | null {
		const discord = this.rest;
		if (!discord || !this.botUserId || this.closed) { return null; }

		const inspector = new ChannelInspector(discord, this.botUserId);
		return channelId => inspector.inspect(channelId);
	}

	/** Check a channel as it was typed into the dashboard. */
	checkChannel(raw: unknown): Promise<ChannelCheck> {
		const discord = this.rest;
		const probe = discord && this.botUserId && !this.closed
			? {inspector: new ChannelInspector(discord, this.botUserId)}
			: null;

		return checkChannel(raw, probe);
	}

	/** The servers the bot is in. Null when Discord cannot be asked. */
	async listServers(): Promise<ServerEntry[] | null> {
		const discord = this.rest;
		if (!discord || this.closed) { return null; }

		try {
			return await listServers(discord);
		} catch (err) {
			this.logger.warn(`[Chat Relay] Discord would not list the bot's servers:\n${stackOf(err)}`);
			return null;
		}
	}

	/** The channels of one server that the bot can use. Null when Discord cannot be asked. */
	async listChannels(server: string): Promise<ChannelEntry[] | null> {
		const discord = this.rest;
		// The ID becomes part of the address that is asked of Discord, so it has to be one.
		if (!discord || !this.botUserId || this.closed || !isDiscordId(server)) { return null; }

		try {
			return await new ChannelInspector(discord, this.botUserId).usableChannels(server);
		} catch (err) {
			this.logger.warn(`[Chat Relay] Discord would not list the channels of server ${server}:\n${stackOf(err)}`);
			return null;
		}
	}

	/** Check an invite as it was typed into the dashboard. */
	checkInvite(raw: unknown): Promise<InviteCheck> {
		const discord = this.rest;
		const read = discord && !this.closed
			? (code: string) => discord.get(Routes.invite(code), {query: new URLSearchParams({with_counts: "true"})})
			: null;

		return checkInvite(raw, read);
	}

	/** The controller is shutting down: nothing is sent, asked or received after this. */
	async close(): Promise<void> {
		// Nothing to tear down on the REST side; in-flight calls aren't cancellable
		// and will finish or time out. The gateway does need an explicit destroy.
		this.closed = true;
		await this.closeGateway();
	}

	private async closeGateway(): Promise<void> {
		const old = this.client;
		this.client = null;

		if (old) {
			try {
				await old.destroy();
			} catch (err) {
				this.logger.error(`[Chat Relay] Discord gateway shutdown error:\n${stackOf(err)}`);
			}
		}
	}

	/**
	 * Requires an authenticated `rest`: a gateway is only opened with a token Discord took. False
	 * when Discord would not open one.
	 */
	private async openGateway(): Promise<boolean> {
		const token = this.token;
		if (!token || !this.rest || this.client || this.opening) { return true; }

		const newClient = this.discord.gateway();

		newClient.on("messageCreate", (message) => {
			// Ignore a late event from a gateway whose token was removed or replaced.
			if (this.client !== newClient) { return; }
			this.receive(message).catch((err) => {
				this.logger.error(`[Chat Relay] Inbound handler failed:\n${stackOf(err)}`);
			});
		});

		newClient.on("error", err => this.logger.error(`[Chat Relay] Discord gateway error:\n${stackOf(err)}`));
		newClient.on("shardDisconnect", () => {
			// Also said for a gateway that is closed here, which is no longer `client` by then.
			if (this.client !== newClient) { return; }

			this.client = null;
			this.logger.warn("[Chat Relay] Discord gateway disconnected for good; inbound chat is down.");
			newClient.destroy().catch(() => {});
			this.onGatewayLost();
		});

		this.opening = true;
		try {
			await newClient.login(token);
		} catch (err) {
			// Outbound still works off `rest`; only inbound is down.
			this.logger.error(`[Chat Relay] Discord gateway login failed (inbound down):\n${stackOf(err)}`);
			await newClient.destroy().catch(() => {});
			return false;
		} finally {
			this.opening = false;
		}

		// The token was replaced, or the gateway is no longer wanted, while Discord was asked.
		if (this.closed || this.token !== token || !this.wanted) {
			await newClient.destroy().catch(() => {});
			return true;
		}

		this.client = newClient;
		this.logger.info("[Chat Relay] Discord gateway connected; inbound chat enabled.");
		return true;
	}

	private async receive(message: Message): Promise<void> {
		const line = this.closed ? null : readMessage(message);
		if (line) { await this.onMessage(line); }
	}
}


// Where an invite leads, asked of Discord. What an invite setting is, and how one is read,
// is in lib/invites.ts, which the dashboard page shares.

/** What Discord says about an invite, for whoever asked from the dashboard. */
export interface InviteCheck {
	/** `ok` when the link leads to a server. It may still be about to expire: see `expiresAt`. */
	readonly verdict: CheckVerdict;
	/** Why it was refused, in a word or two. Null unless `refused`. */
	readonly brief: string | null;
	/** Why the link cannot be used, in full. Empty when `ok`. */
	readonly problems: readonly string[];
	/** The server the link leads to, and the channel a new member lands in. */
	readonly place: ChannelPlace | null;
	readonly members: number | null;
	readonly online: number | null;
	/** When the link stops working, as Discord wrote it, or null when it never does. */
	readonly expiresAt: string | null;
}

/** Asks Discord for an invite, with the member counts. Rejects as the REST client does. */
export type InviteReader = (code: InviteCode) => Promise<unknown>;

// What Discord answers for a link that leads nowhere, by its JSON error code: "Unknown Invite"
// for a code it never issued or that was revoked, "Invite is expired." for one that ran out.
const DEAD_INVITES: Partial<Record<number, {readonly problem: string, readonly brief: string}>> = {
	// UnknownInvite
	10006: {problem: "it does not exist", brief: "doesn't exist"},
	// InviteIsExpired
	50270: {problem: "it has expired", brief: "expired"},
};

/**
 * Check an invite link as it was typed: that it is one, and that Discord knows it. Discord's
 * reply is read field by field, because it is whatever Discord sent.
 */
export async function checkInvite(raw: unknown, read: InviteReader | null): Promise<InviteCheck> {
	const ended = (verdict: CheckVerdict, brief: string | null, problem: string): InviteCheck => (
		{verdict, brief, problems: [problem], place: null, members: null, online: null, expiresAt: null}
	);
	const refused = (brief: string, problem: string) => ended("refused", brief, problem);
	const unchecked = (problem: string) => ended("unchecked", null, problem);
	const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
	const count = (value: unknown): number | null => (typeof value === "number" ? value : null);

	const setting = parseInviteSetting(raw);
	if (setting.kind === "unset") { return refused("invalid", "no invite code is entered"); }
	if (setting.kind === "off") { return refused("invalid", '"off" prints no invite, so there is no code to check'); }
	if (setting.kind === "invalid") { return refused("invalid", `the value ${setting.problem}`); }
	if (!read) { return unchecked("the bot is not connected to Discord"); }

	let invite: Record<string, unknown>;
	try {
		invite = (await read(setting.code) ?? {}) as Record<string, unknown>;
	} catch (err) {
		const dead = DEAD_INVITES[Number((err as {code?: unknown} | null)?.code)];
		if (dead) { return refused(dead.brief, dead.problem); }

		const reason = err instanceof Error ? err.message : String(err);
		return unchecked(`Discord could not be asked about it (${reason})`);
	}

	const guild = invite["guild"] as Record<string, unknown> | null | undefined;
	const guildId = text(guild?.["id"]);
	const guildName = text(guild?.["name"]);
	if (!guildId || !guildName) { return refused("not a server", "it is not an invite to a server"); }

	const channel = invite["channel"] as Record<string, unknown> | null | undefined;
	return {
		verdict: "ok",
		brief: null,
		problems: [],
		place: {
			channelName: text(channel?.["name"]) ?? "",
			guildId,
			guildName,
			guildIcon: text(guild?.["icon"]),
		},
		members: count(invite["approximate_member_count"]),
		online: count(invite["approximate_presence_count"]),
		expiresAt: text(invite["expires_at"]),
	};
}


// What the bot may do in a channel, asked of Discord before anything is sent there.
//
// A channel that does not exist, that the bot cannot see or cannot write to is known at
// startup and after every channel change, with the reason, instead of being found out
// from a failed send.
//

/** The part of the REST client that is used here. */
export interface RestReader {
	get(route: `/${string}`, options?: {query?: URLSearchParams}): Promise<unknown>;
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
	if (typeof err !== "object" || err === null || !("code" in err)) { return null; }
	return typeof err.code === "number" ? err.code : null;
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

/** Asks Discord about channels on behalf of the bot. One per check: it remembers the servers it read. */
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
			kind: MESSAGE_CHANNELS.get(channel.type),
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

	/**
	 * The channels of a server that the bot can read and send in. The others are left out, so
	 * the name of a channel the bot cannot see is told to nobody. Threads are not listed by
	 * Discord: one is entered by its ID.
	 */
	async usableChannels(guildId: string): Promise<ChannelEntry[]> {
		const {guild, member} = await this.guildContext(guildId);
		const listed = await this.rest.get(Routes.guildChannels(guildId)) as ListedChannel[];

		return usableChannels(listed, guild, member);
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
		const guild = await this.rest.get(Routes.guild(guildId)) as APIGuild;
		const member = await this.rest.get(Routes.guildMember(guildId, this.botUserId)) as APIGuildMember;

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
		return {level: "info", text: `Discord channel ${channel}: the bot can read and send. Used by ${users}.`};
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
