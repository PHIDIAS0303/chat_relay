import type {CheckVerdict} from "../index.js";

// What the dashboard has been told about the values in its fields.
//
// Every row that shows the same channel or invite, such as each instance behind one default,
// reads the same entry here. So a value is asked about once, however many rows show it, and
// they all fill in together.
//
// Nothing here imports React or Clusterio, so it runs on plain data.
//

/** Where the lookup of one value stands. */
export type Lookup<T> =
	/** This account cannot ask. No request is pending and retrying will not help. */
	| {readonly state: "denied"}
	| {readonly state: "asking"}
	| {readonly state: "answered", readonly result: T}
	/** A request was sent but failed, for example during a controller outage. */
	| {readonly state: "failed"};

const DENIED = {state: "denied"} as const;
const ASKING = {state: "asking"} as const;
const FAILED = {state: "failed"} as const;

export class LookupCache<T> {
	private readonly entries = new Map<string, Lookup<T>>();
	private readonly asked = new Map<string, Promise<void>>();
	private readonly listeners = new Set<() => void>();
	// An answer that arrives after `clear` belongs to what was true before it.
	private generation = 0;
	private version = 0;

	constructor(private readonly ask: (key: string) => Promise<T>, readonly allowed = true) {}

	get(key: string): Lookup<T> | undefined {
		return this.allowed ? this.entries.get(key) : DENIED;
	}

	/** Ask about a value, unless it was asked about already. */
	request(key: string): void {
		if (!this.get(key)) { void this.refresh(key); }
	}

	/** Recheck in the background. Keep the previous verdict visible until the new answer arrives. */
	refresh(key: string): Promise<void> {
		if (!this.allowed) { return Promise.resolve(); }
		const pending = this.asked.get(key);
		if (pending) { return pending; }

		const generation = this.generation;
		const answer = (entry: Lookup<T>) => {
			if (generation !== this.generation) { return; }
			this.asked.delete(key);
			this.set(key, entry);
		};

		// The control link can also fail synchronously while reconnecting.
		const request = this.query(key).then(
			result => answer({state: "answered", result}),
			() => answer(FAILED),
		);
		this.asked.set(key, request);
		if (!this.entries.has(key)) { this.set(key, ASKING); }
		return request;
	}

	/** The entry of a value once it has been answered, asking first when nobody did. */
	async settled(key: string): Promise<Lookup<T> | undefined> {
		this.request(key);
		await this.asked.get(key);
		return this.get(key);
	}

	/** Forget matching results. Only mounted fields will request them again. */
	invalidateWhere(matches: (entry: Lookup<T>) => boolean): void {
		let changed = false;
		for (const [key, entry] of this.entries) {
			if (!this.asked.has(key) && matches(entry)) {
				this.entries.delete(key);
				changed = true;
			}
		}
		if (changed) { this.changed(); }
	}

	/** Forget every answer: what they said depended on something that has changed. */
	clear(): void {
		this.generation += 1;
		this.entries.clear();
		this.asked.clear();
		this.changed();
	}

	/** Called on every change. Returns the function that stops it. */
	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	};

	/** A number that is different after every change. */
	getVersion = (): number => this.version;

	private async query(key: string): Promise<T> {
		return this.ask(key);
	}

	private set(key: string, entry: Lookup<T>): void {
		this.entries.set(key, entry);
		this.changed();
	}

	private changed(): void {
		this.version += 1;
		for (const listener of [...this.listeners]) { listener(); }
	}
}

/**
 * Whether a value may be stored, going by its lookup. `no`: Discord refused it. `checking`:
 * the answer is not in yet. A value Discord could not be asked about may be stored: a channel
 * has to be enterable before the bot is connected.
 */
export type Saveable = "yes" | "checking" | "no";

export function saveable(lookup: Lookup<{readonly verdict: CheckVerdict}> | undefined): Saveable {
	if (!lookup || lookup.state === "asking") { return "checking"; }
	if (lookup.state === "denied" || lookup.state === "failed") { return "yes"; }
	return lookup.result.verdict === "refused" ? "no" : "yes";
}
