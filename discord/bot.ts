import {randomUUID} from "node:crypto";
import {
	Client, EmbedBuilder, GatewayIntentBits, REST, RESTJSONErrorCodes, Routes, type APIGuildMember,
	type APIRole, type Interaction,
	type Message, type RawFile,
} from "discord.js";
import {
	BotStatus, NOTICES, type NotificationCard, type ChannelEntry, type InboundState, type ServerEntry,
} from "../index.js";
import {escapeMarkup} from "../lib/markup.js";
import {isDiscordId, type ChannelId} from "../lib/channels.js";
import {stackOf} from "../lib/diagnostics.js";
import type {PeopleResult} from "../lib/lookupMessages.js";
import {
	ChannelInspector, channelFailure, checkChannel, hasMessageContentIntent, listServers,
	type ChannelAccess, type ChannelCheck, type RestReader,
} from "./access.js";
import type {CommandGuard} from "../lib/discordCommands.js";
import {checkInvite, type InviteCheck} from "./invites.js";
import {applicationEmojis, type EmojiSession} from "./emojis.js";
import {
	answerInteraction, checkRegistration, listCommands, syncCommands, type CommandHandler, type CommandRest,
	type Registration,
} from "./commands.js";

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
/** One line may not fill a channel. */
const MAX_PIECES = 5;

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
	verbose(message: string): unknown;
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
	post(route: `/${string}`, options: {body: unknown, files?: RawFile[], signal?: AbortSignal}): Promise<unknown>;
}

function cardPost(content: string, card: NotificationCard, attach: boolean) {
	if ("mapJpeg" in card) {
		const file = {name: "ping.jpg", data: Buffer.from(card.mapJpeg), contentType: "image/jpeg"};
		return {body: messageBody(content), files: [file]};
	}
	if ("researchIcon" in card) {
		const embed = new EmbedBuilder().setColor(0x59b8ec).setTitle(NOTICES.RESEARCH.label)
			.setImage("attachment://research.png");
		const file = {name: "research.png", data: Buffer.from(card.researchIcon, "base64"), contentType: "image/png"};
		return {body: {...messageBody(content), embeds: [embed.toJSON()]}, files: [file]};
	}
	const embed = new EmbedBuilder().setTitle(escapeMarkup(card.title).slice(0, 256)).setColor(0xf0b742);
	if (card.description) { embed.setDescription(escapeMarkup(card.description)); }
	const files: RawFile[] = [];
	if (attach && card.icon?.startsWith("iVBORw0KGgo")) {
		files.push({name: "achievement.png", data: Buffer.from(card.icon, "base64"), contentType: "image/png"});
		embed.setThumbnail("attachment://achievement.png");
	}
	return {body: {...messageBody(content), embeds: [embed.toJSON()]}, files};
}

function cardText(content: string, card: NotificationCard) {
	if (!("title" in card)) { return content; }
	const suffix = content.endsWith(" -test") ? " -test" : "";
	return `${content.slice(0, content.length - suffix.length)} — ${escapeMarkup(card.title)}${suffix}`;
}

async function postCard(
	discord: RestClient, route: `/${string}`, chunk: string, card: NotificationCard, attach: boolean,
	current: () => boolean,
) {
	try {
		await discord.post(route, cardPost(chunk, card, attach));
	} catch (err) {
		// Only retry a definite permission rejection. A timeout might have delivered the card.
		if ((err as {code?: number})?.code !== RESTJSONErrorCodes.MissingPermissions) { throw err; }
		if (!current()) { return false; }
		await discord.post(route, {body: messageBody(cardText(chunk, card))});
	}
	return true;
}

/** The part of a gateway client that is used here. discord.js's own fits. */
export interface GatewayClient {
	on(event: "messageCreate", listener: (message: Message) => void): unknown;
	on(event: "interactionCreate", listener: (interaction: Interaction) => void): unknown;
	on(event: "error", listener: (err: Error) => void): unknown;
	/** discord.js says this when the connection is gone and it will not open it again. */
	on(event: "shardDisconnect", listener: () => void): unknown;
	login(token: string): Promise<unknown>;
	destroy(): Promise<unknown>;
}

/** Where the bot gets its two connections from. The tests hand it ones that do not reach Discord. */
export interface DiscordConnections {
	rest(token: string): RestClient & Pick<CommandRest, "delete" | "patch">;
	/** Discord refuses one that reads messages to a bot without the Message Content intent. */
	gateway(readsMessages: boolean): GatewayClient;
}

/** How long the page's checks share what they read about a server. */
const PAGE_LOOKUP_MS = 1_000;

/** The real connections. The tests replace only the gateway, so that they send with this REST client. */
export const DISCORD_JS: DiscordConnections = {
	rest: token => new REST({version: "10"}).setToken(token),
	gateway: readsMessages => new Client({intents: [
		GatewayIntentBits.Guilds,
		...readsMessages ? [GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] : [],
	]}),
};

export class DiscordBot {
	private emojis?: EmojiSession;
	private rest: RestClient & Pick<CommandRest, "delete" | "patch"> | null = null;
	private client: GatewayClient | null = null;
	private token: string | null = null;
	private session = randomUUID();
	private commandLifetime = new AbortController();
	/** Identifies this connection without sharing its credentials with the dashboard. */
	get commandSession(): string { return this.session; }

	private botUserId: string | null = null;
	private closed = false;
	private page: {discord: RestClient, inspector: ChannelInspector, until: number} | null = null;
	// Whether `listen` was last asked to receive, and whether a gateway is being opened for it.
	private wanted = false;
	private opening = false;
	/** Whether the open gateway reads messages, or only takes commands. */
	private readsChat = false;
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
		private readonly commands: CommandHandler = {ours: () => false, use: async () => "", suggest: () => []},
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
		// A token change can wait behind gateway work. Retire reviews and pending command writes now.
		this.session = randomUUID();
		this.commandLifetime.abort();
		this.commandLifetime = new AbortController();
		this.emojis = undefined;
		this.current = new BotStatus("connecting", null, null);
	}

	/** Stable only for this authenticated connection. Chat never requests the inventory. */
	emojiSession(): EmojiSession | undefined {
		if (this.closed || this.current.state !== "connected" || !this.token || !this.botUserId) { return undefined; }
		this.emojis ??= applicationEmojis(this.botUserId, this.token);
		return this.emojis;
	}

	/**
	 * Drop the connection there is and make one with this token. True when Discord took the
	 * token: the bot can then send and answer, and `listen` decides whether it also receives.
	 */
	async connect(token: string | undefined): Promise<boolean> {
		this.markConnecting();
		const {signal} = this.commandLifetime;
		// Drop both halves first: the old REST client holds the previous token, and
		// the old gateway is logged in with it.
		this.rest = null;
		this.token = null;
		this.botUserId = null;
		this.wanted = false;
		await this.closeGateway();
		if (signal.aborted) { return false; }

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
			if (signal.aborted) { return false; }
			// 401 is Discord's answer to a token it does not know. Anything else says nothing
			// about the token.
			const refused = (err as {status?: unknown} | null)?.status === 401;
			this.current = new BotStatus(refused ? "refused" : "unreachable", null, null);
			const what = refused ? "Discord token rejected" : "Discord could not be reached";
			this.logger.error(`[Chat Relay] ${what}:\n${stackOf(err)}`);
			return false;
		}

		if (this.closed || signal.aborted) { return false; }
		// Without it the gateway refuses the login, with an error that does not say what to do.
		const readsMessages = await hasMessageContentIntent(newRest);
		if (this.closed || signal.aborted) { return false; }
		this.botUserId = userId;
		this.session = randomUUID();
		this.rest = newRest;
		this.token = token;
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
		if (this.current.readsMessages !== false || await this.readIntent() !== true) { return false; }
		this.logger.verbose("[Chat Relay] The bot now has the Message Content intent.");
		return true;
	}

	/** Whether the bot has the intent now, also in its status. Null when that is unknown. */
	private async readIntent(): Promise<boolean | null> {
		const discord = this.rest;
		const before = this.current;
		if (!discord || this.closed || before.state !== "connected") { return null; }

		const readsMessages = await hasMessageContentIntent(discord);
		// Another token may have been stored while Discord was asked.
		if (readsMessages === null || this.rest !== discord || this.current !== before) { return null; }

		this.current = new BotStatus("connected", before.name, readsMessages, before.userId, before.avatar);
		return readsMessages;
	}

	/**
	 * Receive what is written in Discord, the commands that people use there, or nothing. Sending does not depend
	 * on it. False when the gateway was wanted and could not be opened: asking again later may open it.
	 */
	async listen(chat: boolean, commands = false): Promise<boolean> {
		this.wanted = chat || commands;
		// Commands arrive without the Message Content intent. A missing one must not stop them too.
		const readsChat = chat && !(commands && this.current.readsMessages === false);
		if (this.client && this.readsChat !== readsChat) { await this.closeGateway(); }
		if (this.wanted) {
			if (await this.openGateway(readsChat)) { return true; }
			// The intent can be taken away at any time, and Discord does not say so before it refuses.
			return commands && readsChat && await this.readIntent() === false && this.openGateway(false);
		}

		await this.closeGateway();
		return true;
	}

	/** Post one line to a channel. Nothing is sent while the bot is not connected. */
	async send(
		channelId: ChannelId, message: string, card?: NotificationCard, current?: () => boolean,
	): Promise<SendOutcome> {
		// Not configured, or the token was rejected. connect() already logged it.
		const discord = this.rest;
		if (this.closed || !discord) { return {sent: 0}; }

		// trim() here also means an empty chat line produces zero chunks rather than
		// a 50006 'cannot send an empty message' from Discord.
		// Map requests already checked Attach Files before fetching the JPEG.
		const map = card && "mapJpeg" in card;
		const access = card && !map ? await this.inspector()?.(channelId) : undefined;
		const canPost = () => !this.closed && this.rest === discord && (!current || current());
		const embed = card && (map || (access?.canEmbed && ("title" in card || access.canAttach)));
		const text = card && !embed ? cardText(message, card) : message;
		const chunks = splitMessage(text.trim(), MAX_MESSAGE_LENGTH);
		if (chunks.length > MAX_PIECES) {
			chunks.length = MAX_PIECES;
			chunks.push("… (the rest of this line is too long)");
		}
		let sent = 0;

		for (const chunk of chunks) {
			if (!canPost()) { break; }
			try {
				// discord.js REST handles rate limits (429) and retries for us.
				const route = Routes.channelMessages(channelId);
				if (embed && sent === 0) {
					if (!await postCard(discord, route, chunk, card, Boolean(access?.canAttach), canPost)) { break; }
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

	/** The names and descriptions of the bot's commands on a Discord server. Null while it is not connected. */
	private async registered(guild: string, signal: AbortSignal) {
		const discord = this.rest;
		if (!discord || !this.botUserId || this.closed || this.current.state !== "connected") { return null; }
		const live = AbortSignal.any([signal, this.commandLifetime.signal]);
		const commands = await listCommands(discord, this.botUserId, guild, live);
		live.throwIfAborted();
		return commands;
	}

	async listCommands(guild: string, signal: AbortSignal): Promise<ReadonlyMap<string, string> | null> {
		const commands = await this.registered(guild, signal);
		return commands && new Map(commands.map(({name, description}) => [name, description]));
	}

	async inspectCommand(guild: string, name: string, expected: Registration | undefined, signal: AbortSignal) {
		const commands = await this.registered(guild, signal);
		return commands && checkRegistration(commands, name, expected);
	}

	/** Put commands on a Discord server, and take removed ones off it. False while the bot is not connected. */
	async updateCommands(
		guild: string, wanted: readonly Registration[], removed: readonly (string | Registration)[],
		signal: AbortSignal, guard?: CommandGuard,
	): Promise<boolean | {identity: string}> {
		const discord = this.rest;
		if (!discord || !this.botUserId || this.closed || this.current.state !== "connected") { return false; }
		const live = AbortSignal.any([signal, this.commandLifetime.signal]);
		const result = await syncCommands(discord, this.botUserId, guild, wanted, removed, live, guard);
		live.throwIfAborted();
		return result;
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

	/**
	 * The page checks every channel at once, and most are on the same server. Its checks share what
	 * they read about a server. Only for as long as a page takes to load: whoever fixes a role in Discord
	 * and refreshes must not get the old answer.
	 */
	private pageInspector(): ChannelInspector | null {
		const discord = this.rest;
		if (!discord || !this.botUserId || this.closed) { return null; }
		const now = performance.now();
		if (this.page?.discord !== discord || this.page.until <= now) {
			const inspector = new ChannelInspector(discord, this.botUserId);
			this.page = {discord, inspector, until: now + PAGE_LOOKUP_MS};
		}
		return this.page.inspector;
	}

	/** Check a channel as it was typed into the dashboard. */
	checkChannel(raw: unknown): Promise<ChannelCheck> {
		const inspector = this.pageInspector();
		return checkChannel(raw, inspector && {inspector});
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
		const inspector = this.pageInspector();
		// The ID becomes part of the address that is asked of Discord, so it has to be one.
		if (!inspector || !isDiscordId(server)) { return null; }

		try {
			return await inspector.usableChannels(server);
		} catch (err) {
			this.logger.warn(`[Chat Relay] Discord would not list the channels of server ${server}:\n${stackOf(err)}`);
			return null;
		}
	}

	/** The roles of one server that somebody can be given. Null when Discord cannot be asked. */
	async listRoles(server: string): Promise<{id: string, name: string}[] | null> {
		const discord = this.rest;
		if (!discord || this.closed || !isDiscordId(server)) { return null; }
		try {
			const roles = await discord.get(Routes.guildRoles(server)) as APIRole[];
			// Everyone has the role with the ID of the server. A managed one belongs to a bot or to boosters.
			return roles.filter(role => role.id !== server && !role.managed)
				.sort((a, b) => b.position - a.position).map(({id, name}) => ({id, name}));
		} catch (err) {
			this.logger.warn(`[Chat Relay] Discord would not list the roles of server ${server}:\n${stackOf(err)}`);
			return null;
		}
	}

	/**
	 * People on one server whose username starts with this text, or the one with this ID. Null when Discord cannot be
	 * asked. Searching needs no privileged intent, but a list of everybody would.
	 */
	async findPeople(server: string, text: string): Promise<PeopleResult["people"] | null> {
		const discord = this.rest;
		if (!discord || this.closed || !isDiscordId(server)) { return null; }
		try {
			const people = ({user: {id, username, avatar, bot}}: APIGuildMember) => (
				bot ? [] : [{id, username, avatar: avatar ?? null}]
			);
			if (isDiscordId(text)) {
				return people(await discord.get(Routes.guildMember(server, text)) as APIGuildMember);
			}
			const query = new URLSearchParams({query: text, limit: "100"});
			const members = await discord.get(Routes.guildMembersSearch(server), {query}) as APIGuildMember[];
			// Discord also finds nicknames, and anybody can take the nickname of somebody else.
			const typed = text.toLowerCase();
			return members.flatMap(people).filter(({username}) => username.toLowerCase().startsWith(typed));
		} catch (err) {
			if ((err as {code?: unknown}).code === RESTJSONErrorCodes.UnknownMember) { return []; }
			this.logger.warn(`[Chat Relay] Discord would not search the people of server ${server}:\n${stackOf(err)}`);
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
		this.closed = true;
		this.commandLifetime.abort();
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
	private async openGateway(readsChat: boolean): Promise<boolean> {
		const token = this.token;
		if (!token || !this.rest || this.client || this.opening) { return true; }

		const newClient = this.discord.gateway(readsChat);

		newClient.on("messageCreate", (message) => {
			// Ignore a late event from a gateway whose token was removed or replaced.
			if (!readsChat || this.client !== newClient) { return; }
			this.receive(message).catch(() => {
				this.logger.error("[Chat Relay] Failed to process an incoming Discord message.");
			});
		});

		newClient.on("interactionCreate", (interaction) => {
			if (this.client !== newClient || this.closed) { return; }
			answerInteraction(interaction, this.commands).catch((err) => {
				this.logger.error(`[Chat Relay] A Discord command was not answered:\n${stackOf(err)}`);
			});
		});

		newClient.on("error", err => this.logger.error(`[Chat Relay] Discord gateway error:\n${stackOf(err)}`));
		newClient.on("shardDisconnect", () => {
			// Also said for a gateway that is closed here, which is no longer `client` by then.
			if (this.client !== newClient) { return; }

			this.client = null;
			this.logger.warn("[Chat Relay] Discord gateway disconnected for good; nothing from Discord arrives.");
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
		this.readsChat = readsChat;
		this.logger.info(`[Chat Relay] Discord gateway connected; ${readsChat ? "inbound chat" : "commands"} enabled.`);
		return true;
	}

	private async receive(message: Message): Promise<void> {
		const line = this.closed ? null : readMessage(message);
		if (line) { await this.onMessage(line); }
	}
}
