import type {Actor, ChatEvent} from "./chatMessages.js";
import {oneLine} from "./oneLine.js";
import type {InstanceView} from "./channels.js";

// Only controller receipt order matters. Different game clocks can be minutes apart.
const JOIN_WINDOW = 2000;
const LEAVE_WINDOW = 5000;
const SWITCH_WINDOW = 30000;
const MAX_PENDING = 1024;
const RECENT_LIMIT = 8192;
const RECENT_MS = 120000;
const DRAIN_MS = 3000;
const EXCLUDED = new Set(["banned", "kicked", "kicked_and_deleted", "server_shutdown", "shutdown"]);

export type Presence = {
	kind: "JOIN" | "LEAVE";
	instance: InstanceView;
	seconds: number;
	message: string;
	values: {player: string, online: number, action?: string};
};

type Hold<T> = {event: T, deadline: number, timer: ReturnType<typeof setTimeout>};

/** A join or leave that names its player and has a believable count. */
function presenceOf(
	instance: InstanceView, {kind, values, message}: ChatEvent, name: string, seconds: number,
): Presence | undefined {
	if ((kind !== "JOIN" && kind !== "LEAVE") || !values) { return; }
	// Older hosts send the exact name. Newer ones clean the display, never the key used for pairing.
	const player = oneLine(name);
	if (values.player !== name && values.player !== player) { return; }
	const {online} = values;
	if (online === undefined || !Number.isSafeInteger(online) || online < (kind === "JOIN" ? 1 : 0)) { return; }
	return {instance, kind, seconds, message, values: {player, online, action: values.action}};
}

/**
 * Match before starting asynchronous work. Never block the host's queue for a possible move.
 * Only the sends themselves are serialized, separately for each exact player name.
 */
export class TransferBuffer<T extends Presence> {
	private readonly pending = new Map<string, Hold<T>>();
	private readonly recent = new Map<string, number>();
	private readonly sending = new Map<string, Promise<void>>();
	private stopped = false;

	constructor(
		private readonly snapshot: (event: Presence) => T,
		private readonly deliver: (first: T, second?: T) => Promise<void>,
		private readonly onError: (err: unknown) => void,
	) {}

	private duplicate(instanceId: number, actor: Actor, now: number) {
		const key = `${instanceId}:${actor.id}`;
		if ((this.recent.get(key) ?? 0) > now) { return true; }
		for (const [oldest, expiry] of this.recent) {
			if (expiry > now && this.recent.size < RECENT_LIMIT) { break; }
			this.recent.delete(oldest);
		}
		this.recent.set(key, now + RECENT_MS);
		return false;
	}

	private send(name: string, action: () => Promise<void>) {
		// Start at once if nothing is ahead, so a crash notice cannot overtake the event it releases.
		const prior = this.sending.get(name);
		const task = (prior ? prior.then(action) : action()).catch(this.onError);
		this.sending.set(name, task);
		return task.finally(() => {
			if (this.sending.get(name) === task) { this.sending.delete(name); }
		});
	}

	/** Wait behind this player's joins and leaves, but not behind the artwork or map of other events. */
	private async follow(name: string, original: () => Promise<void>) {
		// Even an empty wait would let the next frame of a burst go first.
		const ahead = this.sending.get(name);
		if (ahead) { await ahead; }
		return original();
	}

	private take(name: string) {
		const held = this.pending.get(name);
		if (held) {
			clearTimeout(held.timer);
			this.pending.delete(name);
		}
		return held;
	}

	private release(name: string) {
		const held = this.take(name);
		if (held) { void this.send(name, () => this.deliver(held.event)); }
	}

	private hold(name: string, event: T, now: number, reasonCode?: string) {
		if (this.pending.size >= MAX_PENDING) { this.release(this.pending.keys().next().value!); }
		const departure = reasonCode === "switching_servers" ? SWITCH_WINDOW : LEAVE_WINDOW;
		const wait = event.kind === "JOIN" ? JOIN_WINDOW : departure;
		const timer = setTimeout(() => this.release(name), wait);
		timer.unref();
		this.pending.set(name, {event, deadline: now + wait, timer});
	}

	async receive(
		instance: InstanceView, request: ChatEvent, seconds: number, enabled: boolean, original: () => Promise<void>,
	) {
		if (this.stopped) { return; }
		const {actor, kind} = request;
		if (!actor) { return original(); }
		const {name, delayed, reasonCode} = actor;
		const now = performance.now();
		if (this.duplicate(instance.id, actor, now)) { return; }
		// Without detection an event is only ordered behind what was already held for the player.
		if (!enabled && !this.pending.has(name) && !this.sending.has(name)) { return original(); }
		const prior = this.take(name);
		const presence = presenceOf(instance, request, name, seconds);
		if (!presence) {
			if (prior) { void this.send(name, () => this.deliver(prior.event)); }
			return this.follow(name, original);
		}

		// Even an immediately released event may wait behind a slow send for this player.
		const event = this.snapshot(presence);
		if (!enabled || delayed || !instance.running || EXCLUDED.has(reasonCode ?? "")) {
			if (prior) { void this.send(name, () => this.deliver(prior.event)); }
			return this.send(name, () => this.deliver(event));
		}
		if (prior) {
			// A same-instance join then leave is a visit. Only leave then join can be a reconnect.
			if (now < prior.deadline && kind !== prior.event.kind
				&& (kind === "JOIN" || instance.id !== prior.event.instance.id)) {
				return this.send(name, () => this.deliver(prior.event, event));
			}
			void this.send(name, () => this.deliver(prior.event));
		}

		this.hold(name, event, now, reasonCode);
	}

	flush(instanceId?: number) {
		for (const [name, {event}] of this.pending) {
			if (instanceId === undefined || event.instance.id === instanceId) { this.release(name); }
		}
	}

	async drain() {
		this.stopped = true;
		this.flush();
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				Promise.all(this.sending.values()),
				new Promise<void>(resolve => { timer = setTimeout(resolve, DRAIN_MS); }),
			]);
		} finally {
			clearTimeout(timer);
		}
	}
}
