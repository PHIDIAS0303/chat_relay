import type {ChannelId} from "./channels.js";
import {MessageTemplate} from "./messages.js";
import {transferLine} from "./outbound.js";
import {channelOn, type RelayConfig, type Route, type Routes, type Side} from "./routes.js";
import type {Presence} from "./transferBuffer.js";

/** A join or leave with the route it had when it arrived. */
export type HeldPresence = Presence & {route: Route | null};

/** What posting needs from the relay. */
export interface Delivery {
	config(): RelayConfig;
	readonly routes: Routes;
	/** Whether a maintenance channel shares the server, with the event still allowed there. */
	maintenanceOpen(event: Presence, route: Route): Promise<boolean>;
	/** Say once that maintenance channel settings keep these events out. */
	maintenanceSkipped(event: Presence): void;
	render(event: Presence, channel: ChannelId): string | null;
	post(channel: ChannelId, source: string, message: string, current: () => boolean): Promise<void>;
}

const SIDES: readonly Side[] = ["chat", "maintenance"];

function sideOf(event: HeldPresence, channel: ChannelId) {
	return SIDES.find(side => event.route && channelOn(event.route, side) === channel);
}

/** Posts a join or leave, or the two halves of one move as a single line. */
export class PresenceDelivery {
	constructor(private readonly relay: Delivery) {}

	readonly snapshot = (event: Presence): HeldPresence => ({
		...event, route: this.relay.routes.read(event, this.relay.config()),
	});

	/** A stuck channel must not hold up the other one. */
	readonly deliver = async (first: HeldPresence, second?: HeldPresence): Promise<void> => {
		const events = second ? [first, second] : [first];
		const channels = new Set<ChannelId>();
		for (const event of events) {
			const {route} = event;
			if (!route) { continue; }
			for (const side of SIDES) {
				const channel = channelOn(route, side);
				if (channel) { channels.add(channel); }
			}
		}
		// Nothing may be awaited before the posts start. A crash notice would overtake the departure it released.
		for (const event of events) {
			const now = this.relay.routes.read(event, this.relay.config());
			if (now && now.target !== "chat" && !now.maintenance) { this.relay.maintenanceSkipped(event); }
		}
		await Promise.all([...channels].map(channel => this.post(channel, events)));
	};

	private open(event: HeldPresence, channel: ChannelId) {
		const side = sideOf(event, channel);
		return Boolean(side && event.route && this.relay.routes.open(event, event.route, side));
	}

	/** Only a channel authorized for both halves can learn that the player moved. */
	private async post(channel: ChannelId, events: HeldPresence[]) {
		const verified: HeldPresence[] = [];
		for (const event of events) {
			if (!event.route || !this.open(event, channel)) { continue; }
			if (sideOf(event, channel) === "maintenance" && !await this.relay.maintenanceOpen(event, event.route)) {
				continue;
			}
			verified.push(event);
		}
		const allowed = verified.filter(event => this.open(event, channel));
		const [a, b] = allowed;
		if (!a) { return; }
		const {source, message} = b ? this.move(a, b)
			: {source: a.instance.name, message: this.relay.render(a, channel)};
		if (message) {
			await this.relay.post(channel, source, message, () => allowed.every(event => this.open(event, channel)));
		}
	}

	private move(a: HeldPresence, b: HeldPresence) {
		const config = this.relay.config();
		const [leave, join] = a.kind === "LEAVE" ? [a, b] : [b, a];
		const {name: source, hostName, details: instance} = join.instance;
		const reconnect = leave.instance.id === join.instance.id;
		const kind = reconnect ? "RECONNECT" : "TRANSFER";
		const {message, values} = transferLine(
			join.values.player, join.values.online, source, reconnect ? undefined : leave.instance.name,
		);
		const format = MessageTemplate.forEvent(kind, config.template, config.templates?.[kind], {
			instance, hostName, values,
		});
		return {source, message: format.render(source, message, join.seconds)};
	}
}
