import type * as lib from "@clusterio/lib";
import {
	describeAccess, type BotLogger, type ChannelAccess, type DiscordMessage, type SendOutcome,
} from "./discord/index.js";
import {NOTICE_KINDS, type BotStatus, type ChatKind, type NoticeKind} from "./index.js";
import {TokenBuckets} from "./lib/buckets.js";
import {ChannelDirectory, sameServer, type ChannelId, type InstanceView} from "./lib/channels.js";
import {stackOf, type Diagnostic} from "./lib/diagnostics.js";
import {parseInviteSetting} from "./lib/invites.js";
import {MessageTemplate, type HostEvent} from "./lib/messages.js";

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

/**
 * Runs something again later, and later still each time it is asked to: after `firstMs`, then
 * twice as long, up to `maxMs`. For what failed for a reason that passes, such as Discord not
 * answering.
 */
export class RetrySchedule {
	private delay: number;
	private timer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly firstMs: number,
		private readonly maxMs: number,
		private readonly run: () => void,
	) {
		this.delay = firstMs;
	}

	/** Run once more, after the wait that is due. One run is waiting at a time. */
	schedule(): void {
		this.cancel();

		this.timer = setTimeout(() => {
			this.timer = null;
			this.run();
		}, this.delay);
		// The timer alone does not keep the process running.
		this.timer.unref?.();
		this.delay = Math.min(this.delay * 2, this.maxMs);
	}

	/** Drop the run that is waiting. The next wait is as long as it was going to be. */
	cancel(): void {
		if (this.timer !== null) { clearTimeout(this.timer); }
		this.timer = null;
	}

	/** It worked, or will not be tried again: the next wait is the first one. */
	reset(): void {
		this.cancel();
		this.delay = this.firstMs;
	}
}

/**
 * Runs what it is given one at a time, in the order it was given. One that fails is the failure
 * of whoever asked for it, and does not stop the ones after it.
 */
export class Serial {
	private chain: Promise<unknown> = Promise.resolve();

	run<T>(task: () => Promise<T>): Promise<T> {
		const result = this.chain.then(task, task);
		this.chain = result.catch(() => {});
		return result;
	}
}

/** One line for the controller log about how the relay is set up. */
export interface Diagnostic {
	readonly level: "info" | "warn";
	readonly text: string;
}

export type DiagnosticWriter = (diagnostic: Diagnostic) => void;

/** What went wrong, with where: the stack of an error, and anything else as text. */
export const stackOf = (err: unknown): string => (err as {stack?: string} | null)?.stack ?? String(err);

/**
 * Writes the state of something that is checked again and again. A line is written when
 * it first appears and not again while it stays true, so a check that runs on every config
 * change does not repeat itself.
 */
export class ChangeReporter {
	private previous = new Set<string>();

	constructor(private readonly write: DiagnosticWriter) {}

	report(current: readonly Diagnostic[]): void {
		for (const diagnostic of current) {
			if (!this.previous.has(diagnostic.text)) { this.write(diagnostic); }
		}

		this.previous = new Set(current.map(diagnostic => diagnostic.text));
	}

	/** Forget what was written, so the next report writes everything. */
	reset(): void {
		this.previous.clear();
	}
}

/**
 * Runs something once per key. For a failure that repeats on every chat line, which is how
 * one bad channel turns into a 10k-line log file.
 */
export class OncePerKey<K> {
	private readonly seen = new Set<K>();

	once(key: K, run: () => void): void {
		if (this.seen.has(key)) { return; }

		this.seen.add(key);
		run();
	}

	/** Let it run again for this key. */
	forget(key: K): void {
		this.seen.delete(key);
	}

	reset(): void {
		this.seen.clear();
	}
}

/** The part of the bot the relay uses. `DiscordBot` fits. */
export interface RelayBot {
	readonly status: BotStatus;
	markConnecting(): void;
	connect(token: string | undefined): Promise<boolean>;
	refreshIntent(): Promise<boolean>;
	listen(wanted: boolean): Promise<boolean>;
	send(channelId: ChannelId, message: string, achievement?: Achievement): Promise<SendOutcome>;
	inspector(): ((channelId: ChannelId) => Promise<ChannelAccess>) | null;
	close(): Promise<void>;
}

/** The settings of the controller that the relay reads, as they are stored. */
export interface RelayConfig {
	readonly token: string | undefined;
	readonly defaultChannel: unknown;
	readonly maintenance: {
		readonly defaultChannel: unknown;
		readonly selected: Readonly<Record<NoticeKind, boolean>>;
	} | null;
	readonly template: unknown;
	readonly invite: unknown;
	readonly notices: Readonly<Record<NoticeKind, boolean>>;
}

type LiveEvent =
	| {kind: ChatKind, instance: InstanceView, message: string, seconds: number, achievement?: Achievement}
	| {kind: "INSTANCE", instance: InstanceView, previous: lib.InstanceStatus | undefined, status: lib.InstanceStatus}
	| {kind: "HOST", hostName: string, event: HostEvent};

/** Delivery and access checks must agree on which destinations are active. */
function routeForKind(config: RelayConfig, kind: LiveEvent["kind"]) {
	if (kind === "CHAT") { return "chat"; }
	if (!config.notices[kind]) { return null; }
	return config.maintenance?.selected[kind] ? "maintenance" : "chat";
}

/** What the relay needs of the cluster. Read each time, so it is what the cluster is right now. */
export interface Cluster {
	config(): RelayConfig;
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
				config.defaultChannel, this.cluster.instances(), config.maintenance?.defaultChannel,
			);
		}
		return this.currentDirectory;
	}

	/** Everything that is known to be wrong from the config alone. */
	private checkSettings(): void {
		const config = this.cluster.config();
		const problems = this.directory(config).problems();

		if (MessageTemplate.parse(config.template).isFallback) {
			problems.push({
				level: "warn",
				text: "Invalid chat_relay.message_template. Using the default template.",
			});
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
		const inspect = this.bot.inspector();
		if (!inspect) { return; }

		const found: Diagnostic[] = [];

		const config = this.cluster.config();
		const usage = this.directory(config).usage({
			host: routeForKind(config, "HOST"),
			instanceMaintenance: NOTICE_KINDS.some(kind => (
				kind !== "HOST" && routeForKind(config, kind) === "maintenance"
			)),
		});
		for (const [channelId, usedBy] of usage) {
			const access = await inspect(channelId);
			// A newer check will report the updated routes.
			if (this.accessCheckQueued) { return; }
			if (access.place) { this.serverIds.set(channelId, access.place.guildId); }
			found.push(describeAccess(channelId, access, usedBy));
		}

		this.accessReport.report(found);
	}

	// The check is several requests to Discord. It is queued instead of awaited, so neither
	// controller startup nor a config change waits on it, and changes that arrive while one
	// is queued share it.
	private requestAccessCheck(): void {
		if (this.accessCheckQueued) { return; }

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
	private async post(channelId: ChannelId, source: string, message: string, achievement?: Achievement) {
		const outcome = await this.bot.send(channelId, message, achievement);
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
	chat(instance: InstanceView, seconds: number, message: string, kind: ChatKind = "CHAT", achievement?: Achievement) {
		return this.dispatch({kind, instance, message, seconds, achievement});
	}

	// ---------------------------------------------------------------- notices

	// Notices are not awaited: the controller should not wait on Discord to finish a
	// status change or a host handshake.
	private readonly logNoticeFailure = (err: unknown) => {
		this.logger.error(`[Chat Relay] Notice failed:\n${stackOf(err)}`);
	};

	// A channel cannot move between servers. Reuse the IDs learned by the normal access check.
	// A startup notice can arrive before that check, so resolve missing IDs on demand.
	private async verifyServers(chat: ChannelId, maintenance: ChannelId): Promise<boolean> {
		if (!this.serverIds.has(chat) || !this.serverIds.has(maintenance)) {
			const inspect = this.bot.inspector();
			if (!inspect) { return false; }
			for (const id of [chat, maintenance]) {
				if (this.serverIds.has(id)) { continue; }
				const {place} = await inspect(id);
				if (!place) { return false; }
				this.serverIds.set(id, place.guildId);
			}
		}
		return sameServer(this.serverIds.get(chat), this.serverIds.get(maintenance));
	}

	// A config edit or deletion can race Discord's checks. Drop the old notice instead of rerouting it.
	private stillUsesMaintenance(
		kind: LiveEvent["kind"], instance: InstanceView | undefined, directory: ChannelDirectory,
		route: {chat: ChannelId, maintenance: ChannelId | null},
	): boolean {
		const latest = this.cluster.config();
		if (routeForKind(latest, kind) !== "maintenance") { return false; }
		const current = this.directory(latest);
		if (current === directory) { return true; }

		const updated = instance && this.cluster.instances().find(item => item.id === instance.id);
		if (instance && !updated) { return false; }
		const now = current.destination(updated, true);
		return now?.chat === route.chat && now.maintenance === route.maintenance;
	}

	private async dispatch(event: LiveEvent): Promise<void> {
		const config = this.cluster.config();
		const target = routeForKind(config, event.kind);
		if (!target) { return; }

		const format = MessageTemplate.parse(config.template);
		const seconds = "seconds" in event ? event.seconds : Math.floor(Date.now() / 1000);
		let message: string | null;
		switch (event.kind) {
			case "HOST":
				message = format.hostNotice(event.hostName, event.event, seconds);
				break;
			case "INSTANCE":
				message = format.instanceNotice(event.instance.name, event.previous, event.status, seconds);
				break;
			default:
				message = format.render(event.instance.name, event.message, seconds);
		}
		if (!message) { return; }

		const instance = event.kind === "HOST" ? undefined : event.instance;
		const source = event.kind === "HOST" ? `host ${event.hostName}` : event.instance.name;
		const card = event.kind === "ACHIEVEMENT" ? event.achievement : undefined;
		const directory = this.directory(config);
		const route = directory.destination(instance, target === "maintenance");
		if (target === "chat") {
			if (route) { await this.post(route.chat, source, message, card); }
			return;
		}
		const key = String(instance?.id ?? "host");
		if (route?.maintenance) {
			const verified = await this.verifyServers(route.chat, route.maintenance);
			if (!this.stillUsesMaintenance(event.kind, instance, directory, route)) { return; }
			if (verified) {
				this.skippedMaintenance.forget(key);
				await this.post(route.maintenance, source, message, card);
				return;
			}
		}
		if (!directory.destination(instance, false)) { return; }
		this.skippedMaintenance.once(key, () => this.logger.warn(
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

		this.dispatch({kind: "INSTANCE", instance, previous, status}).catch(this.logNoticeFailure);
	}

	/** A host connected or disconnected. It is not tied to one instance, so its lines go to the default channel. */
	hostEvent(hostName: string, event: HostEvent): void {
		this.dispatch({kind: "HOST", hostName, event}).catch(this.logNoticeFailure);
	}

	// ---------------------------------------------------------------- inbound

	/** A line somebody wrote in a server. Lines by bots, and empty ones, are not passed on. */
	async receive(message: DiscordMessage): Promise<void> {
		// Stopped instances are left out here, so a busy channel does not turn into one
		// failed send per message for each of them. A channel no instance uses stops here too.
		const instances = this.directory().listeners(message.channelId);
		if (instances.length === 0) { return; }

		if (!this.buckets.take(message.channelId)) { return; }

		for (const instance of instances) {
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

		if (await this.bot.listen(this.directory().hasInstanceChannel())) {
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

		if (!await this.bot.connect(this.cluster.config().token)) {
			if (this.bot.status.state === "unreachable" && !this.shuttingDown) {
				this.reconnect.schedule();
			} else {
				this.reconnect.reset();
			}
			return;
		}

		this.reconnect.reset();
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
