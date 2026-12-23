import type {Actor, ChatEvent} from "./chatMessages.js";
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
	values: {player: string, online: number};
};

type Hold<T> = {event: T, deadline: number, timer: ReturnType<typeof setTimeout>};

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
		const prior = this.sending.get(name) ?? Promise.resolve();
		const task = prior.then(action).catch(this.onError);
		this.sending.set(name, task);
		return task.finally(() => {
			if (this.sending.get(name) === task) { this.sending.delete(name); }
		});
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
		const {actor, kind, values, message} = request;
		if (!actor) { return original(); }
		const {name, delayed, reasonCode} = actor;
		const now = performance.now();
		if (this.duplicate(instance.id, actor, now)) { return; }
		const prior = this.take(name);
		const presence = kind === "JOIN" || kind === "LEAVE";
		const online = values?.online;
		if (!presence || name !== values?.player || online === undefined
			|| !Number.isSafeInteger(online) || online < (kind === "JOIN" ? 1 : 0)) {
			if (prior) { void this.send(name, () => this.deliver(prior.event)); }
			return this.send(name, original);
		}

		// Even an immediately released event may wait behind a slow send for this player.
		const event = this.snapshot({instance, kind, seconds, message, values: {player: name, online}});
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
