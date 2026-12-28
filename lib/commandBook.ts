import {timeout, ValidationError} from "@clusterio/lib";
import type {Replace, SaveOutcome} from "./commandMessages.js";
import {stackOf} from "./diagnostics.js";
import {
	InvalidValue, MAX_COMMANDS, readCommand, type CommandRemoval, type Commands, type DiscordCommand,
} from "./discordCommands.js";
import {Serial} from "./serial.js";

/** discord.js can wait for an hour when Discord asks it to. */
const DISCORD_PATIENCE_MS = 15_000;

interface Listing {
	taken: string;
	matches: boolean;
	identity?: string;
}

export interface BookKeeping {
	session(): string;
	read(): unknown;
	write(commands: Commands): void;
	/** Whether the command can run on this instance. */
	serverExists(id: number): boolean;
	/** What the bot has on a Discord server: names and descriptions. Null while the bot is not connected. */
	existing(guild: string, signal: AbortSignal): Promise<ReadonlyMap<string, string> | null>;
	/** Compare the reviewed registration, including the option list and Discord permissions. */
	inspect(guild: string, name: string, expected: DiscordCommand | undefined, signal: AbortSignal):
		Promise<{entry?: Listing} | null>;
	/**
	 * Add or replace commands on a Discord server and delete others there. False while the bot is not connected.
	 * Nothing more is changed there once the signal is aborted.
	 */
	publish(guild: string, wanted: Commands, removed: readonly CommandRemoval[], signal: AbortSignal): Promise<boolean>;
	readonly logger: {warn(message: string): unknown, audit(message: string): unknown};
}

/** What Discord is told about a command. It never hears whether one is on, or who may use it. */
const inDiscord = (command: DiscordCommand) => (
	JSON.stringify([command.guild, command.description, command.servers, command.allServers, command.parameters])
);
const saved = (note: string | null = null): SaveOutcome => ({saved: true, note});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The commands that admins saved, here and in Discord. */
export class CommandBook {
	// One at a time, so that Discord ends up with the version that is stored.
	private readonly publishing = new Serial();
	private readonly unusable = new Set<string>();

	constructor(private readonly keep: BookKeeping) {}

	private stored() { return Object.entries(this.keep.read() ?? {}) as [string, unknown][]; }

	/** Every command that can be used. A config file can hold others, which are named in the log once. */
	all(): Commands {
		// Not by assignment, which would lose the name `__proto__`.
		return Object.fromEntries(this.stored().flatMap(([name, raw]) => {
			try {
				return [[name, readCommand(name, raw)]];
			} catch (err) {
				if (!(err instanceof InvalidValue)) { throw err; }
				if (!this.unusable.has(name)) {
					this.unusable.add(name);
					this.keep.logger.warn(
						`[Chat Relay] Ignoring the Discord command ${JSON.stringify(name)}: ${err.message}`);
				}
				return [];
			}
		}));
	}

	get(name: string): DiscordCommand | undefined {
		return new Map(Object.entries(this.all())).get(name);
	}

	/**
	 * Save a command, or delete it with null. What the bot already has under this name from somewhere else is only
	 * replaced when the admin agreed.
	 * Turning it off, deleting it and changing grants on the same server take effect even if Discord is down.
	 */
	async save(
		user: string, name: string, raw: DiscordCommand | null, expected: DiscordCommand | null,
		replace: Replace = false, reviewedSession?: string,
	): Promise<SaveOutcome> {
		if (reviewedSession !== undefined) { this.checkSession(reviewedSession); }
		const current = this.get(name) ?? null;
		if (!same(current, expected)) { return {saved: false, stored: current}; }
		const session = replace ? replace.session : this.keep.session();
		const removal = reviewedSession && current ? {name, command: current} : name;
		if (!raw) {
			if (!current) { return saved(); }
			this.store(user, name, null);
			return this.publishing.run(async () => saved(await this.takeOff(current.guild, removal, session)));
		}
		const next = this.check(name, raw, current);
		if (current && !same(current, next) && inDiscord(current) === inDiscord(next)) {
			this.store(user, name, next);
			return saved();
		}
		return this.publishing.run(async () => {
			const before = this.get(name) ?? null;
			if (!same(before, expected)) { return {saved: false, stored: before}; }
			if (!before && Object.keys(this.all()).length >= MAX_COMMANDS) {
				throw new ValidationError(`Expected up to ${MAX_COMMANDS} commands.`);
			}
			this.checkSession(session);
			const row = await this.lookup(next.guild, name, current, Boolean(reviewedSession));
			this.checkSession(session);
			const checked = this.get(name) ?? null;
			if (!same(checked, expected)) { return {saved: false, stored: checked}; }
			if (reviewedSession && replace && (!row || row.matches)) {
				throw new ValidationError("The Discord conflict changed. Review again without --replace.");
			}
			if (row && !row.matches && (!replace || replace.taken !== row.taken || replace.identity !== row.identity)) {
				const {taken, identity} = row;
				return {saved: false, taken, session, ...identity && {identity}};
			}
			// Discord first. What it refuses is not saved.
			await this.publish(next.guild, {[name]: next}, []);
			this.checkSession(session);
			const stored = this.get(name) ?? null;
			if (!same(stored, expected)) {
				const restored = await this.showStored(name, next, reviewedSession);
				return {
					saved: false, stored,
					...!restored && {note: `Discord may still show your unsaved edit to /${name}.`},
				};
			}
			this.store(user, name, next);
			return saved(current && current.guild !== next.guild
				? await this.takeOff(current.guild, removal, session) : null);
		});
	}

	/** Keep the existing dashboard protocol. A terminal replacement also identifies the exact registration. */
	private async lookup(
		guild: string, name: string, current: DiscordCommand | null, reviewed: boolean,
	): Promise<Listing | undefined> {
		const here = current?.guild === guild ? current : undefined;
		if (reviewed) {
			return (await this.ask(signal => this.keep.inspect(guild, name, here, signal))).entry;
		}
		const taken = (await this.ask(signal => this.keep.existing(guild, signal))).get(name);
		return taken === undefined ? undefined : {taken, matches: here?.description.trim() === taken.trim()};
	}

	private check(name: string, raw: DiscordCommand, current: DiscordCommand | null) {
		let next: DiscordCommand;
		try {
			next = readCommand(name, raw);
		} catch (err) {
			throw err instanceof InvalidValue ? new ValidationError(err.message) : err;
		}
		// One that was deleted later must not keep the command from being turned off.
		if (!next.servers.every(id => current?.servers.includes(id) || this.keep.serverExists(id))) {
			throw new ValidationError("Choose servers that exist.");
		}
		return next;
	}

	/** Entries that cannot be used stay, so that somebody can repair them. */
	private store(user: string, name: string, next: DiscordCommand | null) {
		const others = this.stored().filter(([other]) => other !== name);
		this.keep.write(Object.fromEntries(next ? [...others, [name, next]] : others) as Commands);
		const what = next ? `saved the Discord command /${name}: ${JSON.stringify(next)}`
			: `deleted the Discord command /${name}`;
		this.keep.logger.audit(`[Chat Relay] User ${JSON.stringify(user)} ${what}`);
	}

	/** Somebody was faster while Discord took this change. Bring Discord back to what is stored. */
	private async showStored(name: string, published: DiscordCommand, session?: string) {
		const {guild} = published;
		// Never undo a newer registration made by another tool. A future save can repair a failed sync.
		if (session) {
			const live = await this.lookup(guild, name, published, true).catch(() => null);
			if (this.keep.session() !== session || !live?.matches) { return false; }
		}
		const stored = this.get(name);
		const here = stored?.guild === guild;
		const removal = session ? {name, command: published} : name;
		return this.publish(guild, here ? {[name]: stored} : {}, here ? [] : [removal]).catch(() => false);
	}

	/** What is left there does nothing: the bot does not answer to it any more. */
	private async takeOff(guild: string, removal: CommandRemoval, session: string): Promise<string | null> {
		try {
			this.checkSession(session);
			await this.publish(guild, {}, [removal]);
			return null;
		} catch {
			if (typeof removal !== "string") {
				return `Saved. Could not confirm removal of /${removal.name}. Check the original Discord server.`;
			}
			return `Saved. Discord could not be told, so it can still show /${removal} there. It does nothing.`;
		}
	}

	private checkSession(session: string) {
		if (session !== this.keep.session()) { throw new ValidationError("The bot changed. Check Discord and retry."); }
	}

	private publish(guild: string, wanted: Commands, removed: readonly CommandRemoval[]) {
		return this.ask(signal => this.keep.publish(guild, wanted, removed, signal));
	}

	/** Ask Discord something that it cannot answer while the bot is not connected. */
	private async ask<T>(work: (signal: AbortSignal) => Promise<T | null | false>): Promise<T> {
		// A late change could undo what somebody saves after this one.
		const stop = new AbortController();
		let answer: {value: T | null | false} | null;
		try {
			answer = await timeout(work(stop.signal).then(value => ({value})), DISCORD_PATIENCE_MS, null);
			if (!answer) { throw new Error("Discord did not answer in time"); }
		} catch (err) {
			stop.abort();
			this.keep.logger.warn(`[Chat Relay] Discord did not take a change to its commands:\n${stackOf(err)}`);
			throw new Error("Discord did not take the command. The controller's log says why.", {cause: err});
		}
		if (!answer.value) {
			throw new ValidationError("The bot is not connected to Discord. Try again when it is.");
		}
		return answer.value;
	}
}
