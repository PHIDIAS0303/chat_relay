import type * as lib from "@clusterio/lib";
import {
	describeAccess, MAX_MESSAGE_LENGTH, type ApplicationEmoji, type BotLogger, type ChannelAccess,
	type DiscordMessage, type SendOutcome,
} from "./discord/index.js";
import {NOTICE_KINDS, type NotificationCard, type BotStatus, type ChatKind, type NoticeKind} from "./index.js";
import type {Presence} from "./lib/transferBuffer.js";
import {transferLine} from "./lib/outbound.js";
import type {EventValues} from "./lib/chatMessages.js";
import type {MapLoader} from "./lib/atlas.js";
import {TokenBuckets} from "./lib/buckets.js";
import {ChannelDirectory, sameServer, type ChannelId, type InstanceView} from "./lib/channels.js";
import {ChangeReporter, OncePerKey, stackOf, type Diagnostic} from "./lib/diagnostics.js";
import {parseInviteSetting} from "./lib/invites.js";
import {emojiText, formatItems, hasIconLink, type EmojiLookup, type ItemAssets} from "./lib/items.js";
import type {IconCategory} from "./lib/iconReport.js";
import {MessageTemplate, validateTemplateOverride, type HostEvent} from "./lib/messages.js";
import {formatPings, type PingMode} from "./lib/pings.js";
import {TEMPLATE_KINDS, TEMPLATES, type TemplateKind} from "./lib/templates.js";
import {RetrySchedule} from "./lib/retry.js";
import {Serial} from "./lib/serial.js";
import {deliveryValues, withIcons, type PluginMessage} from "./lib/pluginEvents.js";
import type {Choices} from "./lib/pluginSettings.js";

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
// Nothing here knows Clusterio: the controller plugin (controller.ts) hands it the cluster as a
// `Cluster`, and tells it what happened there.
//

// Factorio chat scroll is a shared, scarce resource; be stricter than Discord is.
const INBOUND_BUCKET_SIZE = 5;
const INBOUND_REFILL_PER_SEC = 0.5;

// How long to wait before Discord is asked again after it could not be reached.
const RECONNECT_FIRST_MS = 30_000;
const RECONNECT_MAX_MS = 15 * 60_000;

/** The part of the bot the relay uses. `DiscordBot` fits. */
export interface RelayBot {
	readonly status: BotStatus;
	markConnecting(): void;
	connect(token: string | undefined): Promise<boolean>;
	refreshIntent(): Promise<boolean>;
	listen(wanted: boolean): Promise<boolean>;
	send(channelId: ChannelId, message: string, card?: NotificationCard, current?: () => boolean): Promise<SendOutcome>;
	inspector(): ((channelId: ChannelId) => Promise<ChannelAccess>) | null;
	close(): Promise<void>;
}

/** The settings of the controller that the relay reads, as they are stored. */
export interface RelayConfig {
	readonly pluginNotices?: Choices;
	readonly token: string | undefined;
	readonly pingMode: PingMode;
	readonly defaultServer?: string | null;
	readonly toDiscord?: boolean;
	readonly toGame?: boolean;
	readonly defaultChannel: unknown;
	readonly maintenance: {
		readonly defaultChannel: unknown;
		readonly selected: Readonly<Record<NoticeKind, boolean>>;
		readonly both?: Partial<Record<NoticeKind, boolean>>;
	} | null;
	readonly template: unknown;
	readonly templates?: Partial<Record<TemplateKind, string | null>>;
	readonly invite: unknown;
	readonly notices: Readonly<Record<NoticeKind, boolean>>;
}

// A maintenance route must still be associated with the same server as at receipt.
type PresenceRoutes = Map<ChannelId, {chat: ChannelId | null, server?: string | null} | null>;
type HeldPresence = Presence & {routes: PresenceRoutes, token?: string};

type LiveEvent =
	| {
		kind: "PLUGIN", instance: InstanceView, key: string, message: PluginMessage, active: () => boolean,
		seconds: number,
	}
	| {
		kind: ChatKind, instance: InstanceView, message: string, seconds: number,
		card?: NotificationCard, map?: MapLoader, values?: EventValues,
	}
	| {
		kind: "INSTANCE", instance: InstanceView, previous: lib.InstanceStatus | undefined, status: lib.InstanceStatus,
		seconds: number,
	}
	| {kind: "HOST", hostName: string, event: HostEvent, seconds: number};

/** Delivery and access checks must agree on which destinations are active. */
function routeForKind(config: RelayConfig, kind: Exclude<LiveEvent["kind"], "PLUGIN">) {
	if (kind === "CHAT") { return config.toDiscord === false ? null : "chat"; }
	if (!config.notices[kind]) { return null; }
	if (!config.maintenance?.selected[kind]) { return "chat"; }
	return config.maintenance.both?.[kind] ? "both" : "maintenance";
}

function targetFor(config: RelayConfig, event: LiveEvent) {
	if (event.kind !== "PLUGIN") { return routeForKind(config, event.kind); }
	const option = config.pluginNotices?.[event.key];
	if (!option?.enabled || !event.active() || !event.instance.running) { return null; }
	if (!config.maintenance || !option.maintenance) { return "chat"; }
	return option.both ? "both" : "maintenance";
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

export class Relay {
	private readonly writeDiagnostic = ({level, text}: Diagnostic) => this.logger[level](`[Chat Relay] ${text}`);

	// What is wrong with the settings and with each channel, written when it changes.
	private readonly settingsReport = new ChangeReporter(this.writeDiagnostic);
	private readonly accessReport = new ChangeReporter(this.writeDiagnostic);

	// Failures that would otherwise repeat on every chat line.
	private readonly refusedChannels = new OncePerKey<ChannelId>();
	private readonly unreachableInstances = new OncePerKey<number>();
	private readonly skippedMaintenance = new OncePerKey<string>();
	private readonly serverIds = new Map<ChannelId, string>();

	/** Per channel: Discord is far chattier than Factorio chat ever is. */
	private readonly buckets = new TokenBuckets(INBOUND_BUCKET_SIZE, INBOUND_REFILL_PER_SEC, (channelId) => {
		this.logger.warn(`[Chat Relay] Rate limiting inbound chat from channel ${channelId}; dropping.`);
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

	constructor(
		private readonly bot: RelayBot,
		private readonly cluster: Cluster,
		private readonly logger: BotLogger,
	) {}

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
			host: routeForKind(config, "HOST"),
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
		const config = this.cluster.config();
		const target = routeForKind(config, kind);
		const directory = this.directory(config);
		const chat = directory.destination(instance, false)?.chat;
		const maintenance = directory.destination(instance, true)?.maintenance;
		return () => {
			const latest = this.cluster.config();
			if (this.shuttingDown || !target || config.token !== latest.token
				|| routeForKind(latest, kind) !== target) { return false; }
			const live = this.cluster.instances().find(item => item.id === instance.id);
			if (!live) { return false; }
			const now = this.directory(latest);
			if (chat !== now.destination(live, false)?.chat) { return false; }
			if (target === "chat") { return Boolean(chat); }
			return Boolean((chat || config.defaultServer === latest.defaultServer)
				&& maintenance === now.destination(live, true)?.maintenance);
		};
	}

	private presenceRoutes(kind: Presence["kind"], instance: InstanceView, config: RelayConfig) {
		const routes: PresenceRoutes = new Map();
		const target = routeForKind(config, kind);
		if (!target) { return routes; }
		const directory = this.directory(config);
		const chat = directory.destination(instance, false)?.chat;
		if (target !== "maintenance" && chat) { routes.set(chat, null); }
		const maintenance = target !== "chat" && directory.destination(instance, true);
		if (maintenance && maintenance.maintenance) {
			routes.set(maintenance.maintenance, {chat: maintenance.chat, server: config.defaultServer});
		}
		return routes;
	}

	snapshotPresence(event: Presence): HeldPresence {
		const config = this.cluster.config();
		return {...event, routes: this.presenceRoutes(event.kind, event.instance, config), token: config.token};
	}

	private stillAuthorized(event: HeldPresence, channel: ChannelId) {
		const config = this.cluster.config();
		const before = event.routes.get(channel);
		if (this.shuttingDown || before === undefined || config.token !== event.token) { return false; }
		const live = this.cluster.instances().find(instance => instance.id === event.instance.id);
		if (!live) { return false; }
		const route = this.presenceRoutes(event.kind, live, config).get(channel);
		if (route === null) { return before === null; }
		return Boolean(route && before && route.chat === before.chat && (route.chat || route.server === before.server));
	}

	/** A stuck channel must not hold up the other one. */
	async deliverPresence(first: HeldPresence, second?: HeldPresence) {
		const events = second ? [first, second] : [first];
		const config = this.cluster.config();
		for (const {kind, instance} of events) {
			const target = routeForKind(config, kind);
			if (!target || target === "chat") { continue; }
			const directory = this.directory(config);
			const route = directory.destination(instance, true);
			if (!route?.maintenance && (route || directory.destination(instance, false))) {
				this.reportMaintenance(instance.id, instance.name, false);
			}
		}
		const channels = new Set(events.flatMap(event => [...event.routes.keys()]));
		await Promise.all([...channels].map(channel => this.postPresence(channel, events)));
	}

	/** Only a channel authorized for both halves can learn that the player moved. */
	private async postPresence(channel: ChannelId, events: HeldPresence[]) {
		const verified: HeldPresence[] = [];
		for (const event of events) {
			if (!this.stillAuthorized(event, channel)) { continue; }
			const route = event.routes.get(channel);
			if (route) {
				const sameServers = await this.verifyServers(route.chat, channel, route.server);
				if (!this.stillAuthorized(event, channel)) { continue; }
				this.reportMaintenance(event.instance.id, event.instance.name, sameServers);
				if (!sameServers) { continue; }
			}
			verified.push(event);
		}
		const allowed = verified.filter(event => this.stillAuthorized(event, channel));
		const current = () => allowed.every(event => this.stillAuthorized(event, channel));
		const [a, b] = allowed;
		if (!a) { return; }
		const config = this.cluster.config();
		if (!b) {
			const {message} = this.renderNotice(a, config, channel);
			if (message) { await this.post(channel, a.instance.name, message, undefined, current); }
			return;
		}
		const [leave, join] = a.kind === "LEAVE" ? [a, b] : [b, a];
		const {name: toInstance, hostName, details: instance} = join.instance;
		const reconnect = leave.instance.id === join.instance.id;
		const kind = reconnect ? "RECONNECT" : "TRANSFER";
		const {message, values} = transferLine(
			join.values.player, join.values.online, toInstance, reconnect ? undefined : leave.instance.name,
		);
		const format = MessageTemplate.forEvent(kind, config.template, config.templates?.[kind], {
			instance, hostName, values,
		});
		await this.post(channel, toInstance, format.render(toInstance, message, join.seconds), undefined, current);
	}

	// ---------------------------------------------------------------- notices

	pluginNotice(instance: InstanceView, key: string, message: PluginMessage, active: () => boolean) {
		return this.dispatch({kind: "PLUGIN", instance, key, message, active, seconds: Math.floor(Date.now() / 1000)});
	}

	// Notices are not awaited: the controller should not wait on Discord to finish a
	// status change or a host handshake.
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

	// A config edit or deletion can race Discord's checks. Drop the old notice instead of rerouting it.
	private stillRouted(
		event: LiveEvent, target: "chat" | "maintenance" | "both", config: RelayConfig,
		route: {chat: ChannelId | null, maintenance: ChannelId | null},
	): boolean {
		const latest = this.cluster.config();
		if (this.shuttingDown || config.token !== latest.token || targetFor(latest, event) !== target) { return false; }
		const instance = event.kind === "HOST" ? undefined : event.instance;
		const updated = instance && this.cluster.instances().find(item => item.id === instance.id);
		if ((instance && !updated) || (event.kind === "PLUGIN" && !updated?.running)) { return false; }
		if (!route.chat && latest.defaultServer !== config.defaultServer) { return false; }
		const now = this.directory(latest).destination(updated, Boolean(route.maintenance));
		return now?.chat === route.chat && now.maintenance === route.maintenance;
	}

	private stillRoutesChat(id: number, channel: ChannelId, token: string | undefined) {
		const latest = this.cluster.config();
		if (this.shuttingDown || latest.token !== token || latest.toDiscord === false) { return false; }
		const live = this.cluster.instances().find(item => item.id === id);
		return live?.running === true && this.directory().destination(live, false)?.chat === channel;
	}

	private render(event: LiveEvent, config: RelayConfig, channel?: ChannelId, names?: ItemAssets["names"]) {
		const {template, pingMode} = config;
		const context = {
			instance: event.kind === "HOST" ? undefined : event.instance.details,
			hostName: event.kind === "HOST" ? event.hostName : event.instance.hostName,
		};
		const format = event.kind === "PLUGIN" ? MessageTemplate.parse(template, context)
			: MessageTemplate.forEvent(event.kind, template, config.templates?.[event.kind], {
				...context, values: "values" in event ? event.values : undefined,
			});
		const {seconds} = event;
		switch (event.kind) {
			case "PLUGIN": {
				const {message, instance} = event;
				if (typeof message === "string") { return format.render(instance.name, message, seconds); }
				const {custom} = message;
				const render = (lookup?: EmojiLookup) => {
					const selected = custom ? MessageTemplate.forPlugin(template, custom.override, {
						...context, values: deliveryValues(custom, lookup),
					}) : format;
					const original = !custom || custom.template.includes("{content}");
					const content = lookup && original ? withIcons(message, lookup) : message.text;
					return selected.render(instance.name, content, seconds);
				};
				const serverId = channel && this.serverIds.get(channel);
				const text = render((category, id) => this.cluster.emoji(instance.id, category, id, serverId));
				return text.length > MAX_MESSAGE_LENGTH ? render() : text;
			}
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

	private async postChat(event: Extract<LiveEvent, {kind: ChatKind}>, channel: ChannelId, config: RelayConfig) {
		const {token, pingMode} = config;
		const current = () => this.stillRoutesChat(event.instance.id, channel, token);
		let latest = config;
		let card: NotificationCard | undefined;
		const {message} = event;
		if (event.map && event.instance.running) {
			const jpeg = await event.map(channel, async () => {
				const access = await this.bot.inspector()?.(channel);
				return Boolean(access?.canAttach && !access.problems.length && current());
			});
			if (!current()) { return; }
			latest = this.cluster.config();
			if (jpeg && latest.pingMode === pingMode) { card = {mapJpeg: jpeg}; }
		}
		const linked = hasIconLink.test(message);
		const names = linked ? await this.cluster.itemNames(event.instance.id) : undefined;
		if (linked) {
			if (!current()) { return; }
			latest = this.cluster.config();
			if (latest.pingMode !== pingMode) { card = undefined; }
		}
		const text = this.render(event, latest, channel, names);
		if (!text) { return; }
		// Discord may still be checking permissions when a route or GPS visibility changes.
		const hasPing = message.includes("\\[gps=");
		const renderedMode = latest.pingMode;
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
		const target = targetFor(config, event);
		if (!target) { return; }

		const instance = event.kind === "HOST" ? undefined : event.instance;
		const directory = this.directory(config);
		const regular = directory.destination(instance, false);
		if (event.kind === "CHAT") {
			if (regular?.chat) { await this.postChat(event, regular.chat, config); }
			return;
		}
		const source = event.kind === "HOST" ? `host ${event.hostName}` : event.instance.name;
		const send = async (channel: ChannelId, route: NonNullable<typeof regular>) => {
			const current = event.kind === "PLUGIN" || target === "both"
				? () => this.stillRouted(event, target, config, route) : undefined;
			if (current && !current()) { return; }
			const {message, card} = this.renderNotice(event, config, channel);
			if (message) { await this.post(channel, source, message, card, current); }
		};
		if (target !== "maintenance" && regular?.chat) {
			await send(regular.chat, regular);
		}
		if (target === "chat") { return; }
		const route = directory.destination(instance, true);
		// Silent status transitions must not cause Discord lookups.
		if ((event.kind === "INSTANCE" || event.kind === "HOST")
			&& !this.renderNotice(event, config).message) { return; }
		const key = instance?.id ?? "host";
		if (route?.maintenance) {
			const verified = await this.verifyServers(route.chat, route.maintenance, config.defaultServer);
			if (!this.stillRouted(event, target, config, route)) { return; }
			if (verified) {
				this.reportMaintenance(key, source, true);
				await send(route.maintenance, route);
				return;
			}
		}
		if (!regular && !route) { return; }
		this.reportMaintenance(key, source, false);
	}

	/** Say once why a maintenance channel stays quiet, and again after it has worked. */
	private reportMaintenance(key: number | "host", source: string, works: boolean) {
		if (works) {
			this.skippedMaintenance.forget(String(key));
			return;
		}
		this.skippedMaintenance.once(String(key), () => this.logger.warn(
			`[Chat Relay] Skipping maintenance notices for ${source}. Choose another channel on the same server.`,
		));
	}

	/**
	 * The status of an instance changed, from `previous` to `status`. `previous` is undefined
	 * for an instance that was just created.
	 */
	instanceStatusChanged(
		instance: InstanceView,
		previous: lib.InstanceStatus | undefined,
		status: lib.InstanceStatus,
	): void {
		// Which instances are running is part of the directory.
		this.forgetDirectory();

		// A created or deleted instance can be the first or the last one with a channel.
		if (previous === undefined || status === "deleted") { this.channelsChanged(); }

		const seconds = Math.floor(Date.now() / 1000);
		this.dispatch({kind: "INSTANCE", instance, previous, status, seconds}).catch(this.logNoticeFailure);
	}

	/** A host connected or disconnected. It is not tied to one instance, so its lines go to the default channel. */
	hostEvent(hostName: string, event: HostEvent): void {
		const seconds = Math.floor(Date.now() / 1000);
		this.dispatch({kind: "HOST", hostName, event, seconds}).catch(this.logNoticeFailure);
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
			} catch (err) {
				// An instance that stops mid-send on a busy channel would otherwise be a log flood.
				this.unreachableInstances.once(instance.id, () => this.logger.error(
					`[Chat Relay] Failed to relay Discord chat to ${instance.name}:\n${stackOf(err)}`,
				));
			}
		}
	}

	// ------------------------------------------------------------- connection

	private queueGateway(): void {
		this.serial.run(() => this.syncGateway()).catch((err) => {
			this.logger.error(`[Chat Relay] Discord gateway sync failed:\n${stackOf(err)}`);
		});
	}

	// The gateway is only worth holding open while some instance has a channel.
	private async syncGateway(): Promise<void> {
		this.gatewayRetry.cancel();

		if (await this.bot.listen(this.cluster.config().toGame !== false && this.directory().hasInstanceChannel())) {
			this.gatewayRetry.reset();
		} else if (this.bot.status.readsMessages === false || this.shuttingDown) {
			// Without the Message Content intent Discord refuses every time. The gateway is
			// asked for again when the dashboard finds that the intent was turned on.
			this.gatewayRetry.reset();
		} else {
			this.gatewayRetry.schedule();
		}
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
