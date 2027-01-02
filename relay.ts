import type * as lib from "@clusterio/lib";
import {
	describeAccess, MAX_MESSAGE_LENGTH, type ApplicationEmoji, type BotLogger, type ChannelAccess,
	type DiscordMessage, type SendOutcome,
} from "./discord/index.js";
import {NOTICE_KINDS, type NotificationCard, type BotStatus, type ChatKind} from "./index.js";
import type {EventValues} from "./lib/chatMessages.js";
import type {MapLoader} from "./lib/atlas.js";
import {Backlog} from "./lib/backlog.js";
import {TokenBuckets} from "./lib/buckets.js";
import {ChannelDirectory, sameServer, type ChannelId, type InstanceView} from "./lib/channels.js";
import {ChangeReporter, OncePerKey, stackOf, type Diagnostic} from "./lib/diagnostics.js";
import {parseInviteSetting} from "./lib/invites.js";
import {emojiText, formatItems, hasIconLink, type EmojiLookup, type ItemAssets} from "./lib/items.js";
import type {IconCategory} from "./lib/iconReport.js";
import {MessageTemplate, validateTemplateOverride, type HostEvent} from "./lib/messages.js";
import {formatPings} from "./lib/pings.js";
import {PresenceDelivery} from "./lib/presenceDelivery.js";
import {RetrySchedule} from "./lib/retry.js";
import {Routes, targetForKind, type LiveEvent, type RelayConfig, type Route} from "./lib/routes.js";
import type {Side} from "./lib/sides.js";
import {Serial} from "./lib/serial.js";
import {TEMPLATE_KINDS, TEMPLATES} from "./lib/templates.js";
import type {Presence} from "./lib/transferBuffer.js";
import type {PluginMessage} from "./lib/pluginEvents.js";
import {deliveryValues, withIcons} from "./lib/pluginV1.js";

export type {RelayConfig} from "./lib/routes.js";

// The relay itself: which line goes to which channel, which instances print a line that was
// written in Discord, and when Discord is asked again after it would not answer.
//
// Everything that talks to Discord is behind the bot (discord/): the token, sending, receiving
// and what the dashboard asks. Connecting and opening or closing the gateway are run one at a
// time here, so a token rotation can't leave one half running on the old credential.
//
// Both directions ask a `ChannelDirectory` (lib/channels.ts) which channel an instance uses.
// One is built from the live config and dropped on every channel setting or instance status
// change, so the two directions can never disagree and nothing goes stale after a rename or
// an edit. `post` takes only a `ChannelId`, which only the directory's parser produces.
//
// `Routes` (lib/routes.ts) decides where an event may go, and checks it again before each post.
// Joins and leaves that may be one move are posted by lib/presenceDelivery.ts.
//
// Nothing here knows Clusterio: the controller plugin (controller.ts) hands it the cluster as a
// `Cluster`, and tells it what happened there.
//

// Factorio chat scroll is a shared, scarce resource; be stricter than Discord is.
const INBOUND_BUCKET_SIZE = 5;
const INBOUND_REFILL_PER_SEC = 0.5;

// Chat lines that may wait for one Discord channel at the same time.
const MAX_WAITING_CHAT = 1000;

// How long to wait before Discord is asked again after it could not be reached.
const RECONNECT_FIRST_MS = 30_000;
const RECONNECT_MAX_MS = 15 * 60_000;

/** The part of the bot the relay uses. `DiscordBot` fits. */
export interface RelayBot {
	readonly status: BotStatus;
	markConnecting(): void;
	connect(token: string | undefined): Promise<boolean>;
	refreshIntent(): Promise<boolean>;
	listen(chat: boolean, commands: boolean): Promise<boolean>;
	send(channelId: ChannelId, message: string, card?: NotificationCard, current?: () => boolean): Promise<SendOutcome>;
	inspector(): ((channelId: ChannelId) => Promise<ChannelAccess>) | null;
	close(): Promise<void>;
}

/** What the relay needs of the cluster. Read each time, so it is what the cluster is right now. */
export interface Cluster {
	config(): RelayConfig;
	refreshIcons(): void;
	refreshServerIcons(): void;
	itemNames(instanceId: number): Promise<ItemAssets["names"]>;
	emoji(instanceId: number, category: IconCategory, id: string, serverId?: string):
		ApplicationEmoji | undefined;
	/** Every instance that can relay: deleted ones and templates are left out. */
	instances(): InstanceView[];
	/** Have an instance print a line that was written in Discord. */
	print(instanceId: number, authorName: string, message: string): Promise<unknown>;
}

/** What an event came from, for the log. */
function sourceOf(event: LiveEvent | Presence) {
	return event.kind === "HOST" ? `host ${event.hostName}` : event.instance.name;
}

export class Relay {
	private readonly writeDiagnostic = ({level, text}: Diagnostic) => this.logger[level](`[Chat Relay] ${text}`);

	// What is wrong with the settings and with each channel, written when it changes.
	private readonly settingsReport = new ChangeReporter(this.writeDiagnostic);
	private readonly accessReport = new ChangeReporter(this.writeDiagnostic);

	// Failures that would otherwise repeat on every chat line or every attempt.
	private readonly refusedChannels = new OncePerKey<ChannelId>();
	private readonly unreachableInstances = new OncePerKey<number>();
	private readonly skippedMaintenance = new OncePerKey<string>();
	private readonly gatewayErrors = new OncePerKey<string>();
	private readonly serverIds = new Map<ChannelId, string>();

	/** Per channel: Discord is far chattier than Factorio chat ever is. */
	private readonly buckets = new TokenBuckets(INBOUND_BUCKET_SIZE, INBOUND_REFILL_PER_SEC, (channelId) => {
		this.logger.warn(`[Chat Relay] Rate limiting inbound chat from channel ${channelId}; dropping.`);
	});

	/** Chat that waits for Discord. After a lost connection, one instance can send 200 lines at once. */
	private readonly chatBacklog = new Backlog<ChannelId>(MAX_WAITING_CHAT, channelId => {
		this.logger.warn(`[Chat Relay] Discord is slow to take chat for channel ${channelId}; dropping lines.`);
	});

	// Serialise reconnects so two quick config changes can't interleave and have
	// the older attempt null out the newer client.
	private readonly serial = new Serial();

	// Kept until a channel setting or an instance's status changes, so a Discord message in
	// a channel nobody relays costs a lookup and not a walk over every instance.
	private currentDirectory: ChannelDirectory | null = null;

	private accessCheckQueued = false;
	private shuttingDown = false;

	// Discord could not be asked, which says nothing about the token, so it is tried again:
	// after half a minute, then twice as long each time, up to a quarter of an hour.
	private readonly reconnect = new RetrySchedule(RECONNECT_FIRST_MS, RECONNECT_MAX_MS, () => {
		this.serial.run(() => this.connect()).catch((err) => {
			this.logger.error(`[Chat Relay] Discord reconnect failed:\n${stackOf(err)}`);
		});
	});

	// A gateway that Discord would not open is asked for again in the same way.
	private readonly gatewayRetry = new RetrySchedule(RECONNECT_FIRST_MS, RECONNECT_MAX_MS, () => this.queueGateway());
	private readonly accessRetry = new RetrySchedule(RECONNECT_FIRST_MS, RECONNECT_MAX_MS, () => {
		this.requestAccessCheck();
	});

	private readonly routes: Routes;
	/** Joins and leaves, which can be two halves of one move. */
	readonly presence: PresenceDelivery;

	constructor(
		private readonly bot: RelayBot,
		private readonly cluster: Cluster,
		private readonly logger: BotLogger,
	) {
		this.routes = new Routes(
			() => cluster.config(), () => cluster.instances(),
			config => this.directory(config), () => this.shuttingDown,
		);
		this.presence = new PresenceDelivery({
			config: () => cluster.config(), routes: this.routes,
			maintenanceOpen: (event, route) => this.maintenanceOpen(event, route),
			maintenanceSkipped: event => this.reportMaintenance(event, false),
			render: (event, channel) => this.renderNotice(event, cluster.config(), channel).message,
			post: (channel, source, message, current) => this.post(channel, source, message, undefined, current),
		});
	}

	/** Say what is wrong with the settings, and connect with the token that is stored. */
	async start(): Promise<void> {
		this.checkSettings();
		await this.connect();
	}

	/** The controller is shutting down: nothing is tried again after this. */
	async shutdown(): Promise<void> {
		this.shuttingDown = true;
		this.reconnect.cancel();
		this.gatewayRetry.cancel();
		this.accessRetry.cancel();
		await this.bot.close();
	}

	// --------------------------------------------------------------- channels

	private forgetDirectory(): void {
		this.currentDirectory = null;
	}

	/** The channel settings as they are right now. */
	private directory(config?: RelayConfig): ChannelDirectory {
		if (!this.currentDirectory) {
			config ??= this.cluster.config();
			this.currentDirectory = new ChannelDirectory(
				config.defaultChannel, this.cluster.instances(),
				config.maintenance?.defaultChannel, config.defaultServer,
			);
		}
		return this.currentDirectory;
	}

	/** Everything that is known to be wrong from the config alone. */
	private checkSettings(): void {
		const config = this.cluster.config();
		const problems = this.directory(config).problems(config.toGame !== false || config.toDiscord !== false);

		if (MessageTemplate.parse(config.template).isFallback) {
			problems.push({
				level: "warn",
				text: "Invalid chat_relay.message_template. Using the default template.",
			});
		}

		for (const kind of TEMPLATE_KINDS) {
			if (validateTemplateOverride(config.templates?.[kind], kind).problem) {
				problems.push({
					level: "warn", text: `Invalid ${TEMPLATES[kind].field}. Using the message template.`,
				});
			}
		}

		// An invite that is not a link is printed to nobody, so it is named here.
		const invite = parseInviteSetting(config.invite);
		if (invite.kind === "invalid") {
			problems.push({level: "warn", text: `chat_relay.discord_invite ${invite.problem}; no invite is printed.`});
		}

		this.settingsReport.report(problems);
	}

	/** Ask Discord about every channel in use: that it exists, and what the bot may do there. */
	private async checkAccess(): Promise<void> {
		if (this.shuttingDown) { return; }
		const inspect = this.bot.inspector();
		if (!inspect) { return; }

		const found: Diagnostic[] = [];
		let transient = false;

		const config = this.cluster.config();
		const usage = this.directory(config).usage({
			host: targetForKind(config, "HOST"),
			instanceMaintenance: NOTICE_KINDS.some(kind => (
				kind !== "HOST" && Boolean(config.notices[kind] && config.maintenance?.selected[kind])
			)) || Boolean(config.maintenance && Object.values(config.pluginNotices ?? {}).some(
				option => option.enabled && option.maintenance
			)),
		});
		for (const [channelId, usedBy] of usage) {
			const access = await inspect(channelId);
			// A newer check will report the updated routes.
			if (this.accessCheckQueued || this.shuttingDown) { return; }
			if (access.unasked) { transient = true; }
			if (access.place) { this.serverIds.set(channelId, access.place.guildId); }
			found.push(describeAccess(channelId, access, usedBy));
		}

		this.accessReport.report(found);
		// A failed channel lookup leaves the server unknown. Recover without waiting for chat or a settings edit.
		if (transient) { this.accessRetry.schedule(); } else { this.accessRetry.reset(); }
		// The first inventory pass can finish before the gateway and channel checks do.
		if (this.serverIds.size) { this.cluster.refreshServerIcons(); }
	}

	/** Only servers with an instance route can supply local emojis. Maintenance must share that server. */
	iconServers(): Map<string, number[]> {
		const servers = new Map<string, number[]>();
		const config = this.cluster.config();
		const directory = this.directory(config);
		for (const instance of this.cluster.instances()) {
			const channel = directory.channelFor(instance);
			const route = channel ?? (config.maintenance && directory.maintenanceFor(instance));
			if (!route) { continue; }
			const serverId = this.serverIds.get(route);
			if (!channel && serverId !== config.defaultServer) { continue; }
			if (!serverId) { continue; }
			const ids = servers.get(serverId);
			if (ids) { ids.push(instance.id); } else { servers.set(serverId, [instance.id]); }
		}
		return servers;
	}

	// The check is several requests to Discord. It is queued instead of awaited, so neither
	// controller startup nor a config change waits on it, and changes that arrive while one
	// is queued share it.
	private requestAccessCheck(): void {
		if (this.accessCheckQueued || this.shuttingDown) { return; }

		this.accessRetry.cancel();
		this.accessCheckQueued = true;
		this.serial.run(async () => {
			this.accessCheckQueued = false;
			await this.checkAccess();
		}).catch((err) => {
			this.logger.error(`[Chat Relay] Discord channel check failed:\n${stackOf(err)}`);
		});
	}

	// --------------------------------------------------------------- outbound

	/** Post one line to a channel. `source` names where it came from in the logs. */
	private async post(
		channelId: ChannelId, source: string, message: string, card?: NotificationCard, current?: () => boolean,
	) {
		const outcome = await this.bot.send(channelId, message, card, current);
		if (outcome.sent > 0) { this.refusedChannels.forget(channelId); }

		const stopped = outcome.stopped;
		if (!stopped) { return; }

		if (stopped.kind === "refused") {
			// The channel is the problem and stays the problem, so say why once, and
			// ask Discord again what the bot may do there.
			this.refusedChannels.once(channelId, () => {
				this.logger.warn(
					`[Chat Relay] Discord channel ${channelId} refused a line from ${source}: ${stopped.reason}.` +
					" Dropping what is sent there.",
				);
				this.requestAccessCheck();
			});
		} else {
			this.logger.error(`[Chat Relay] Discord send failed for ${source}:\n${stackOf(stopped.error)}`);
		}
	}

	/** A line of an instance's game, said at `seconds` since 1970: post it where that instance's chat goes. */
	chat(
		instance: InstanceView, seconds: number, message: string, kind: ChatKind = "CHAT",
		card?: NotificationCard, map?: MapLoader, values?: EventValues,
	) {
		return this.dispatch({kind, instance, message, seconds, card, map, values});
	}

	/** Follow-ups can wait behind this player's pending line. Never send them to a newly enabled route. */
	captureRoute(instance: InstanceView, kind: ChatKind) {
		const event = {kind, instance};
		const route = this.routes.read(event, this.cluster.config());
		return () => Boolean(route && this.routes.unchanged(event, route));
	}

	// ---------------------------------------------------------------- notices

	pluginNotice(instance: InstanceView, key: string, message: PluginMessage, active: () => boolean) {
		return this.dispatch({kind: "PLUGIN", instance, key, message, active, seconds: Math.floor(Date.now() / 1000)})
			// The message was fine. Do not let its plugin take the blame.
			.catch(this.logNoticeFailure);
	}

	// Every notice resolves once Discord has answered or there was nothing to post. A failure is logged here, so a
	// caller that does not wait for it loses nothing.
	private readonly logNoticeFailure = (err: unknown) => {
		this.logger.error(`[Chat Relay] Notice failed:\n${stackOf(err)}`);
	};

	// A channel cannot move between servers. Reuse the IDs learned by the normal access check.
	// A startup notice can arrive before that check, so resolve missing IDs on demand.
	private async verifyServers(chat: ChannelId | null, maintenance: ChannelId, server?: string | null) {
		for (const id of [chat, maintenance]) {
			if (!id || this.serverIds.has(id)) { continue; }
			const access = await this.bot.inspector()?.(id);
			if (!access?.place) { return false; }
			this.serverIds.set(id, access.place.guildId);
		}
		return sameServer(chat ? this.serverIds.get(chat) : server ?? undefined, this.serverIds.get(maintenance));
	}

	/** Whether a maintenance channel shares the server, with the event still allowed there. */
	private async maintenanceOpen(event: LiveEvent | Presence, route: Route): Promise<boolean> {
		let shared = false;
		if (route.maintenance) {
			shared = await this.verifyServers(route.chat, route.maintenance, route.server);
			if (!this.routes.open(event, route, "maintenance")) { return false; }
		}
		this.reportMaintenance(event, shared);
		return shared;
	}

	/** Say once why a maintenance channel stays quiet, and again after it has worked. */
	private reportMaintenance(event: LiveEvent | Presence, works: boolean) {
		const key = event.kind === "HOST" ? "host" : String(event.instance.id);
		if (works) {
			this.skippedMaintenance.forget(key);
			return;
		}
		const source = sourceOf(event);
		this.skippedMaintenance.once(key, () => this.logger.warn(
			`[Chat Relay] Skipping maintenance notices for ${source}. Choose another channel on the same server.`,
		));
	}

	private render(event: LiveEvent, config: RelayConfig, channel?: ChannelId, names?: ItemAssets["names"]) {
		const {template, pingMode} = config;
		const context = {
			instance: event.kind === "HOST" ? undefined : event.instance.details,
			hostName: event.kind === "HOST" ? event.hostName : event.instance.hostName,
		};
		const {seconds} = event;
		if (event.kind === "PLUGIN") {
			const {message, instance} = event;
			const registration = instance.details?.catalog?.providers.get(event.key);
			if (typeof message !== "string" && "values" in message) {
				return MessageTemplate.renderEvent(template, message, {
					...context, instanceName: instance.name, seconds, registration,
				});
			}
			const custom = typeof message !== "string" && message.custom;
			const selected = MessageTemplate.forPlugin(template, custom ? custom.override : null, {
				...context, registration, values: custom ? deliveryValues(custom) : {},
			});
			if (typeof message === "string") { return selected.renderPlugin(instance.name, message, seconds); }
			const render = (lookup?: EmojiLookup) => {
				const original = !custom || custom.template.includes("{content}");
				const content = lookup && original ? withIcons(message, lookup) : message.text;
				return selected.renderPlugin(instance.name, content, seconds, lookup);
			};
			const serverId = channel && this.serverIds.get(channel);
			const text = render((category, id) => this.cluster.emoji(instance.id, category, id, serverId));
			return text.length > MAX_MESSAGE_LENGTH ? render() : text;
		}
		const format = MessageTemplate.forEvent(event.kind, template, config.templates?.[event.kind], {
			...context, values: "values" in event ? event.values : undefined,
		});
		switch (event.kind) {
			case "HOST":
				return format.hostNotice(event.hostName, event.event, seconds);
			case "INSTANCE":
				return format.instanceNotice(event.instance.name, event.previous, event.status, seconds);
			default: {
				const options = {locationsOnly: event.kind !== "CHAT"};
				const render = (lookup?: EmojiLookup) => {
					const location = (id: string) => emojiText(lookup?.("space-location", id));
					const {content} = formatPings(event, pingMode, location);
					if (content === null) { return null; }
					const text = names ? formatItems(content, names, lookup, options) : content;
					return event.kind === "CHAT" ? format.renderChat(event.instance.name, text, seconds)
						: format.render(event.instance.name, text, seconds);
				};
				const serverId = channel && this.serverIds.get(channel);
				const text = render((category, id) => (
					this.cluster.emoji(event.instance.id, category, id, serverId)
				));
				// Count the whole template, including repeated content, before Discord splits the message.
				return text && text.length > MAX_MESSAGE_LENGTH ? render() : text;
			}
		}
	}

	private async postChat(
		event: Extract<LiveEvent, {kind: ChatKind}>, channel: ChannelId, route: Route, config: RelayConfig,
	) {
		const {pingMode} = config;
		const current = () => this.routes.open(event, route, "chat");
		let latest = config;
		let card: NotificationCard | undefined;
		const {message} = event;
		if (event.map && event.instance.running && config.pingMaps !== false) {
			const jpeg = await event.map(channel, async () => {
				const access = await this.bot.inspector()?.(channel);
				return Boolean(access?.canAttach && !access.problems.length && current());
			});
			if (!current()) { return; }
			latest = this.cluster.config();
			if (jpeg && latest.pingMode === pingMode && latest.pingMaps !== false) { card = {mapJpeg: jpeg}; }
		}
		const linked = hasIconLink.test(message);
		const names = linked ? await this.cluster.itemNames(event.instance.id) : undefined;
		if (linked) {
			if (!current()) { return; }
			latest = this.cluster.config();
			if (latest.pingMode !== pingMode || latest.pingMaps === false) { card = undefined; }
		}
		const text = this.render(event, latest, channel, names);
		if (!text) { return; }
		// Discord may still be checking permissions when a route or GPS visibility changes.
		const hasPing = message.includes("\\[gps=");
		const renderedMode = latest.pingMode;
		// The map goes in the first POST synchronously. Later checks cover text chunks and text-only retries.
		const canDeliver = () => current() && (!hasPing || this.cluster.config().pingMode === renderedMode);
		await this.post(channel, event.instance.name, text, card, canDeliver);
	}

	private renderNotice(event: LiveEvent, config: RelayConfig, channel?: ChannelId) {
		const card = (event.kind === "ACHIEVEMENT" || event.kind === "RESEARCH") ? event.card : undefined;
		const location = event.kind !== "PLUGIN" && "message" in event
			&& /\\\[(?:planet|space-location)=/.test(event.message);
		const message = this.render(event, config, channel, location ? new Map() : undefined);
		return {message, card};
	}

	private async dispatch(event: LiveEvent): Promise<void> {
		const config = this.cluster.config();
		const route = this.routes.read(event, config);
		if (!route) { return; }
		const {target, chat, maintenance} = route;
		if (event.kind === "CHAT") {
			if (chat) { await this.chatBacklog.run(chat, () => this.postChat(event, chat, route, config)); }
			return;
		}
		const source = sourceOf(event);
		const send = async (channel: ChannelId, side: Side) => {
			// The last status of a deleted instance still goes to its regular channel.
			const current = event.kind === "PLUGIN" || target !== "chat"
				? () => this.routes.open(event, route, side) : undefined;
			if (current && !current()) { return; }
			const {message, card} = this.renderNotice(event, config, channel);
			if (message) { await this.post(channel, source, message, card, current); }
		};
		if (target !== "maintenance" && chat) { await send(chat, "chat"); }
		if (target === "chat") { return; }
		// Silent status transitions must not cause Discord lookups.
		if ((event.kind === "INSTANCE" || event.kind === "HOST")
			&& !this.renderNotice(event, config).message) { return; }
		if (await this.maintenanceOpen(event, route) && maintenance) { await send(maintenance, "maintenance"); }
	}

	/**
	 * The status of an instance changed, from `previous` to `status`. `previous` is undefined
	 * for an instance that was just created.
	 */
	instanceStatusChanged(
		instance: InstanceView,
		previous: lib.InstanceStatus | undefined,
		status: lib.InstanceStatus,
	): Promise<void> {
		// Which instances are running is part of the directory.
		this.forgetDirectory();

		// A created or deleted instance can be the first or the last one with a channel.
		if (previous === undefined || status === "deleted") { this.channelsChanged(); }

		const seconds = Math.floor(Date.now() / 1000);
		return this.dispatch({kind: "INSTANCE", instance, previous, status, seconds}).catch(this.logNoticeFailure);
	}

	/** A host connected or disconnected. It is not tied to one instance, so its lines go to the default channel. */
	hostEvent(hostName: string, event: HostEvent): Promise<void> {
		const seconds = Math.floor(Date.now() / 1000);
		return this.dispatch({kind: "HOST", hostName, event, seconds}).catch(this.logNoticeFailure);
	}

	// ---------------------------------------------------------------- inbound

	/** A line somebody wrote in a server. Lines by bots, and empty ones, are not passed on. */
	async receive(message: DiscordMessage): Promise<void> {
		// Stopped instances are left out here, so a busy channel does not turn into one
		// failed send per message for each of them. A channel no instance uses stops here too.
		if (this.cluster.config().toGame === false) { return; }
		const instances = this.directory().listeners(message.channelId);
		if (instances.length === 0) { return; }

		if (!this.buckets.take(message.channelId)) { return; }

		for (const instance of instances) {
			if (this.cluster.config().toGame === false) { return; }
			try {
				await this.cluster.print(instance.id, message.authorName, message.content);
			} catch {
				// An instance that stops mid-send on a busy channel would otherwise be a log flood.
				this.unreachableInstances.once(instance.id, () => this.logger.error(
					`[Chat Relay] Failed to relay Discord chat to ${instance.name}.`,
				));
				continue;
			}
			this.unreachableInstances.forget(instance.id);
		}
	}

	// ------------------------------------------------------------- connection

	private queueGateway(): void {
		void this.serial.run(() => this.syncGateway());
	}

	// The gateway is only worth holding open while some instance has a channel, or for commands. An error
	// that the bot did not expect counts as a gateway that would not open.
	private async listen(): Promise<boolean> {
		try {
			const {toGame, commands} = this.cluster.config();
			const chat = toGame !== false && this.directory().hasInstanceChannel();
			return await this.bot.listen(chat, Boolean(commands));
		} catch (err) {
			// The stack also says who asked, so the same error can come with another stack.
			this.gatewayErrors.once(String(err), () => this.logger.error(
				"[Chat Relay] Messages and commands from Discord do not reach the game." +
				" Sending to Discord still works." +
				`${this.gatewayCanRecover ? " Trying again until it works." : ""} Reason:\n${stackOf(err)}`,
			));
			return false;
		}
	}

	// Without the Message Content intent Discord refuses chat every time, but not commands. The gateway is
	// asked for again when the dashboard finds that the intent was turned on.
	private get gatewayCanRecover(): boolean {
		if (this.shuttingDown) { return false; }
		return this.bot.status.readsMessages !== false || Boolean(this.cluster.config().commands);
	}

	private async syncGateway(): Promise<void> {
		this.gatewayRetry.cancel();

		if (await this.listen()) {
			this.gatewayRetry.reset();
			this.gatewayErrors.reset();
		} else if (!this.gatewayCanRecover) {
			this.gatewayRetry.reset();
		} else {
			this.gatewayRetry.schedule();
		}
	}

	/** The first command was added or the last one removed. */
	commandsChanged(): void {
		this.queueGateway();
	}

	/** An open gateway is gone, and discord.js will not open it again. */
	gatewayLost(): void {
		if (!this.shuttingDown) { this.queueGateway(); }
	}

	private async connect(): Promise<void> {
		this.reconnect.cancel();
		this.gatewayRetry.cancel();
		this.accessRetry.reset();

		if (!await this.bot.connect(this.cluster.config().token)) {
			if (this.bot.status.state === "unreachable" && !this.shuttingDown) {
				this.reconnect.schedule();
			} else {
				this.reconnect.reset();
			}
			return;
		}

		this.reconnect.reset();
		this.gatewayErrors.reset();
		// Application emojis need the authenticated REST session, even without a gateway.
		if (this.shuttingDown) { return; }
		this.cluster.refreshIcons();
		await this.syncGateway();

		// A new token can be a different bot, so say again what it may do in each channel.
		this.accessReport.reset();
		this.requestAccessCheck();
	}

	/**
	 * How the bot stands, for the top of the plugin's page. A bot without the Message Content
	 * intent is looked at again each time: once the intent is turned on in the Developer Portal,
	 * the gateway that was refused without it is opened, in its turn like every other change to
	 * the connection.
	 */
	async botStatus(): Promise<BotStatus> {
		if (await this.bot.refreshIntent()) { await this.serial.run(() => this.syncGateway()); }
		return this.bot.status;
	}

	// ---------------------------------------------------------------- changes

	/** Another token is stored: connect with it. */
	tokenChanged(): void {
		this.bot.markConnecting();
		this.serial.run(() => this.connect()).catch((err) => {
			this.logger.error(`[Chat Relay] Discord reconnect failed:\n${stackOf(err)}`);
		});
	}

	/** The template or the invite changed: they are only checked, with nothing to reconnect. */
	settingsChanged(): void {
		this.checkSettings();
	}

	/** Notification switches affect outbound access only. Leave the gateway and chat limits alone. */
	noticesChanged(): void {
		this.skippedMaintenance.reset();
		this.requestAccessCheck();
	}

	/** Channels changed somewhere: check them again, and open or close the gateway to match. */
	channelsChanged(): void {
		this.forgetDirectory();
		this.serverIds.clear();
		this.skippedMaintenance.reset();
		this.refusedChannels.reset();
		this.unreachableInstances.reset();
		this.buckets.clear();
		this.checkSettings();
		this.queueGateway();
		this.requestAccessCheck();
	}
}
