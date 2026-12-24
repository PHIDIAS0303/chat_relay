import type * as lib from "@clusterio/lib";
import type {ChatKind, NotificationCard, NoticeKind} from "../index.js";
import type {MapLoader} from "./atlas.js";
import type {ChannelDirectory, ChannelId, InstanceView} from "./channels.js";
import type {EventValues} from "./chatMessages.js";
import type {HostEvent} from "./messages.js";
import type {PingMode} from "./pings.js";
import type {PluginMessage} from "./pluginEvents.js";
import type {Choices} from "./pluginSettings.js";
import type {TemplateKind} from "./templates.js";
import type {Presence} from "./transferBuffer.js";

// Which channels an event may reach. Discord answers slowly, so settings can change between the
// moment an event arrives and the moment it is posted. An event keeps the route it arrived with,
// and the same check runs before every post. It is dropped instead of sent somewhere new.

/** The settings of the controller that the relay reads, as they are stored. */
export interface RelayConfig {
	readonly pluginNotices?: Choices;
	readonly token: string | undefined;
	readonly pingMode: PingMode;
	readonly pingMaps?: boolean;
	readonly defaultServer?: string | null;
	readonly toDiscord?: boolean;
	readonly toGame?: boolean;
	/** Whether somebody in Discord can use a command. */
	readonly commands?: boolean;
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

export type LiveEvent =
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

export type Target = "chat" | "maintenance" | "both";
export type Side = "chat" | "maintenance";

/** The part of an event that decides where it goes. */
export type Routable = LiveEvent | Presence | {kind: ChatKind, instance: InstanceView};

/** Where an event may go, as the settings were when it arrived. */
export interface Route {
	readonly target: Target;
	readonly chat: ChannelId | null;
	readonly maintenance: ChannelId | null;
	/** Without a regular channel, maintenance is only allowed on this server. */
	readonly server: string | null | undefined;
	readonly token: string | undefined;
}

/** Delivery and access checks must agree on which destinations are active. */
export function targetForKind(config: RelayConfig, kind: Exclude<LiveEvent["kind"], "PLUGIN">): Target | null {
	if (kind === "CHAT") { return config.toDiscord === false ? null : "chat"; }
	if (!config.notices[kind]) { return null; }
	if (!config.maintenance?.selected[kind]) { return "chat"; }
	return config.maintenance.both?.[kind] ? "both" : "maintenance";
}

function targetFor(config: RelayConfig, event: Routable): Target | null {
	if (event.kind !== "PLUGIN") { return targetForKind(config, event.kind); }
	const option = config.pluginNotices?.[event.key];
	if (!option?.enabled || !event.active() || !event.instance.running) { return null; }
	if (!config.maintenance || !option.maintenance) { return "chat"; }
	return option.both ? "both" : "maintenance";
}

/** The channel an event may use on one side, or null when it does not go there. */
export function channelOn(route: Route, side: Side): ChannelId | null {
	return route.target === "both" || route.target === side ? route[side] : null;
}

export class Routes {
	constructor(
		private readonly config: () => RelayConfig,
		private readonly instances: () => InstanceView[],
		private readonly directory: (config: RelayConfig) => ChannelDirectory,
		private readonly closed: () => boolean,
	) {}

	/** Where an event may go right now. Null when it is switched off or its instance has no usable channel. */
	read(
		event: Routable, config: RelayConfig, instance = event.kind === "HOST" ? undefined : event.instance,
	): Route | null {
		const target = targetFor(config, event);
		if (!target) { return null; }
		const directory = this.directory(config);
		const regular = directory.destination(instance, false);
		const separate = target === "chat" ? null : directory.destination(instance, true);
		if (!regular && !separate) { return null; }
		return {
			target, chat: (separate ?? regular)!.chat, maintenance: separate?.maintenance ?? null,
			server: config.defaultServer, token: config.token,
		};
	}

	/** The route of the event as it is now. Null once the event may not be posted anywhere. */
	private latest(event: Routable, route: Route) {
		const config = this.config();
		if (this.closed() || config.token !== route.token) { return null; }
		if (event.kind === "HOST") { return this.read(event, config); }
		const live = this.instances().find(instance => instance.id === event.instance.id);
		// Stopped games have nothing left to say, but their last status and departures still count.
		if (!live || ((event.kind === "CHAT" || event.kind === "PLUGIN") && !live.running)) { return null; }
		return this.read(event, config, live);
	}

	/** Whether an event may still be posted to the channel it was given on this side. */
	open(event: Routable, route: Route, side: Side): boolean {
		const now = this.latest(event, route);
		const channel = channelOn(route, side);
		if (!now || !channel || channelOn(now, side) !== channel) { return false; }
		return side === "chat" || (now.chat === route.chat && Boolean(now.chat || now.server === route.server));
	}

	/** Whether every destination is still the same, so a later lookup cannot find a new one. */
	unchanged(event: Routable, route: Route): boolean {
		const now = this.latest(event, route);
		return now?.target === route.target && now.chat === route.chat && now.maintenance === route.maintenance
			&& Boolean(now.chat || now.server === route.server);
	}
}
