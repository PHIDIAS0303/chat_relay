import type {Diagnostic} from "./diagnostics.js";
import type {InstanceDetails} from "./messages.js";
import type {Target} from "./sides.js";

/** A Discord channel ID that passed `parseChannelSetting`. Nothing else produces one. */
export type ChannelId = string & {readonly __channelId: true};

/** One channel setting, read from the config. */
export type ChannelSetting =
	| {readonly kind: "unset"}
	| {readonly kind: "off"}
	| {readonly kind: "channel", readonly id: ChannelId}
	| {readonly kind: "invalid", readonly problem: string};

/** Which setting decided an instance's channel. */
export type SettingSource = "instance" | "default";

/** Where the chat of one instance goes, and which setting said so. */
export type ChannelRoute =
	| {readonly kind: "unset"}
	| {readonly kind: "off", readonly source: SettingSource}
	| {readonly kind: "channel", readonly source: SettingSource, readonly id: ChannelId}
	| {readonly kind: "invalid", readonly source: SettingSource, readonly problem: string};

/** What the directory needs to know about an instance. */
export interface InstanceView {
	readonly id: number;
	readonly name: string;
	readonly running: boolean;
	readonly hostName?: string;
	readonly details?: InstanceDetails;
	/** The instance's `chat_relay.channel_id`, as stored. */
	readonly channel: unknown;
	readonly maintenance?: unknown;
}

// Discord IDs are 64-bit numbers written in decimal. Discord takes none above 2^63 - 1, which
// has 19 digits.
const CHANNEL_ID_RE = /^\d{17,19}$/;
const OFF = "off";

/** Whether a text is written like a Discord ID. A server's ID is written like a channel's. */
export function isDiscordId(text: string): boolean {
	return CHANNEL_ID_RE.test(text);
}

const UNSET = {kind: "unset"} as const;
const NOT_AN_ID = "is not a Discord channel ID";
// A Discord ID does not fit in a JSON number, so its last digits were lost when it was stored.
const IS_A_NUMBER = "is stored as a number, which cannot hold a Discord ID exactly; store it as text, in quotes";

export function parseChannelSetting(raw: unknown): ChannelSetting {
	if (raw === null || raw === undefined) { return UNSET; }
	if (typeof raw === "number") { return {kind: "invalid", problem: IS_A_NUMBER}; }
	if (typeof raw !== "string") { return {kind: "invalid", problem: NOT_AN_ID}; }

	const text = raw.trim();
	if (text === "") { return UNSET; }
	if (text.toLowerCase() === OFF) { return {kind: "off"}; }

	return CHANNEL_ID_RE.test(text)
		? {kind: "channel", id: text as ChannelId}
		: {kind: "invalid", problem: NOT_AN_ID};
}

/** Only an unset value inherits. Invalid and off both suppress the default. */
export function resolveChannel(own: ChannelSetting, fallback: ChannelSetting): ChannelRoute {
	if (own.kind !== "unset") { return {...own, source: "instance"}; }
	if (fallback.kind !== "unset") { return {...fallback, source: "default"}; }
	return UNSET;
}

export function sameServer(first?: string, second?: string): boolean {
	return Boolean(first && first === second);
}

/** A requested maintenance destination must never fall back to chat. */
export function resolveDestination(chat: ChannelId | null, maintenance: ChannelRoute | null) {
	if (!maintenance) { return chat ? {chat, maintenance: null} : null; }
	if (maintenance.kind !== "channel" || maintenance.id === chat) { return null; }
	return {chat, maintenance: maintenance.id};
}

/**
 * The channel settings of the cluster at one moment: the controller default and every
 * instance. The relay (relay.ts) builds one from the live config and keeps it until a channel
 * setting or the status of an instance changes.
 */
export class ChannelDirectory {
	private readonly defaultSetting: ChannelSetting;
	private readonly defaultMaintenance: ChannelSetting;
	private readonly instances: readonly InstanceView[];

	constructor(defaultChannel: unknown, instances: Iterable<InstanceView>, maintenance?: unknown,
		private readonly server?: string | null) {
		const regular = parseChannelSetting(defaultChannel);
		// Older controllers stored a cleared default as "off" (docs/compatibility.md).
		// An instance's own Off still wins.
		this.defaultSetting = server && regular.kind === "off" ? UNSET : regular;
		this.defaultMaintenance = parseChannelSetting(maintenance);
		this.instances = [...instances];
	}

	/** Channel for lines that belong to no instance, such as host notices. */
	get defaultChannel(): ChannelId | null {
		return this.defaultSetting.kind === "channel" ? this.defaultSetting.id : null;
	}

	/**
	 * The instance's own setting decides when it holds anything, and the default when it
	 * does not. A mistyped value relays nothing: it does not fall through to a
	 * channel nobody chose for the instance.
	 */
	routeFor(instance: InstanceView): ChannelRoute {
		return resolveChannel(parseChannelSetting(instance.channel), this.defaultSetting);
	}

	channelFor(instance: InstanceView): ChannelId | null {
		const route = this.routeFor(instance);
		return route.kind === "channel" ? route.id : null;
	}

	/** Outbound only. The relay verifies the server with Discord before posting. */
	destination(instance: InstanceView | undefined, separate: boolean) {
		const regular = instance ? this.routeFor(instance) : this.defaultSetting;
		if (regular.kind === "invalid" || regular.kind === "off") { return null; }
		const chat = regular.kind === "channel" ? regular.id : null;
		// Existing installations may have dormant maintenance settings. Only an explicit
		// default server opts into delivery when no regular channel is configured.
		if (!chat && (!this.server || !isDiscordId(this.server))) { return null; }
		const target = separate
			? resolveChannel(parseChannelSetting(instance?.maintenance), this.defaultMaintenance) : null;
		return resolveDestination(chat, target);
	}

	maintenanceFor(instance?: InstanceView): ChannelId | null {
		return this.destination(instance, true)?.maintenance ?? null;
	}

	/** Running instances that print a message written in this Discord channel. */
	listeners(channelId: string): InstanceView[] {
		return this.instances.filter(instance => instance.running && this.channelFor(instance) === channelId);
	}

	hasInstanceChannel(): boolean {
		return this.instances.some(instance => this.channelFor(instance) !== null);
	}

	/** Every channel something is sent to, with the names of what uses it. */
	usage({host, instanceMaintenance}: {
		host: Target | null, instanceMaintenance: boolean,
	}): Map<ChannelId, string[]> {
		const usage = new Map<ChannelId, string[]>();

		const add = (channel: ChannelId | null, label: string) => {
			if (!channel) { return; }
			const names = usage.get(channel);
			if (names) {
				names.push(label);
			} else {
				usage.set(channel, [label]);
			}
		};
		for (const instance of this.instances) {
			add(this.channelFor(instance), instance.name);
			if (instanceMaintenance) { add(this.maintenanceFor(instance), `${instance.name} maintenance`); }
		}
		if (host === "chat" || host === "both") { add(this.defaultChannel, "host notices"); }
		if (host === "maintenance" || host === "both") { add(this.maintenanceFor(), "host maintenance"); }
		return usage;
	}

	/** Every setting that cannot work as written. Known without sending anything. */
	problems(chatEnabled = true): Diagnostic[] {
		const problems: string[] = [];

		if (this.defaultSetting.kind === "invalid") {
			problems.push(
				`chat_relay.default_channel_id ${this.defaultSetting.problem}. Nothing is relayed through it.`,
			);
		}

		const withoutChannel: string[] = [];
		for (const instance of this.instances) {
			const own = parseChannelSetting(instance.channel);
			if (own.kind === "invalid") {
				problems.push(
					`chat_relay.channel_id of instance ${instance.name} ${own.problem}.` +
					" Nothing is relayed for the instance.",
				);
			}

			if (chatEnabled && this.routeFor(instance).kind === "unset" && !this.maintenanceFor(instance)) {
				withoutChannel.push(instance.name);
			}
		}

		if (withoutChannel.length > 0) {
			problems.push(
				`No Discord channel for ${withoutChannel.join(", ")}: set chat_relay.default_channel_id on the` +
				" controller or chat_relay.channel_id on the instance. Their chat is not relayed.",
			);
		}

		return problems.map(text => ({level: "warn", text}));
	}
}
