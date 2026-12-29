import {timeout, ValidationError} from "@clusterio/lib";
import type {Replace, SaveOutcome} from "./commandMessages.js";
import {stackOf} from "./diagnostics.js";
import {
	InvalidValue, MAX_COMMANDS, readCommand, type CommandGuard, type CommandRemoval, type Commands, type DiscordCommand,
} from "./discordCommands.js";
import {Serial} from "./serial.js";

/** discord.js can wait for an hour when Discord asks it to. */
const DISCORD_PATIENCE_MS = 15_000;

interface Listing {
	id: string;
	taken: string;
	matches: boolean;
	identity: string;
}

export interface BookKeeping {
	session(): string;
	read(): unknown;
	write(commands: Commands): void;
	/** Whether the command can run on this instance. */
	serverExists(id: number): boolean;
	/** Compare the reviewed registration, including the option list and Discord permissions. */
	inspect(guild: string, name: string, expected: DiscordCommand | undefined, signal: AbortSignal):
		Promise<{entry?: Listing} | null>;
	/**
	 * Add or replace commands on a Discord server and delete others there. False while the bot is not connected.
	 * Nothing more is changed there once the signal is aborted.
	 */
	publish(
		guild: string, wanted: Commands, removed: readonly CommandRemoval[], signal: AbortSignal, guard?: CommandGuard,
	): Promise<boolean | {identity: string}>;
	readonly logger: {warn(message: string): unknown, audit(message: string): unknown};
}

/** What Discord is told about a command. It never hears whether one is on, or who may use it. */
const inDiscord = (command: DiscordCommand) => (
	JSON.stringify([command.guild, command.description, command.servers, command.allServers, command.parameters])
);
const saved = (note: string | null = null): SaveOutcome => ({saved: true, note});
const removalWarning = (name: string) => (
	`Saved. Could not confirm removal of /${name}. Check the original Discord server.`
);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The commands that admins saved, here and in Discord. */
export class CommandBook {
	// One at a time, so that Discord ends up with the version that is stored.
	private readonly publishing = new Serial();
	// An immediate local delete may coincide with a Discord write. The write owns its rollback.
	private applying?: {name: string; guild: string; removed: boolean};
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
		if (!raw) {
			if (!current) { return saved(); }
			const active = this.applying;
			this.store(user, name, null);
			return this.publishing.run(async () => {
				if (active?.name === name && active.guild === current.guild) {
					// A second delete could remove a new listing created after the first cleanup.
					return saved(active.removed ? null : removalWarning(name));
				}
				return saved(await this.takeOff(current.guild, {name, command: current}, session));
			});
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
			const here = current?.guild === next.guild ? current : undefined;
			const {entry: row} = await this.ask(signal => this.keep.inspect(next.guild, name, here, signal));
			this.checkSession(session);
			const checked = this.get(name) ?? null;
			if (!same(checked, expected)) { return {saved: false, stored: checked}; }
			if (replace && (!row || row.matches)) {
				throw new ValidationError(reviewedSession
					? "The Discord conflict changed. Review again without --replace."
					: "The Discord listing changed. Review it again.");
			}
			if (row && !row.matches && (!replace || replace.taken !== row.taken || replace.identity !== row.identity)) {
				const {taken, identity} = row;
				return {saved: false, taken, session, identity};
			}
			const conflict = await this.publish(user, name, next, expected, session, row);
			if (conflict) { return conflict; }
			return saved(current && current.guild !== next.guild
				? await this.takeOff(current.guild, {name, command: current}, session) : null);
		});
	}

	private async publish(
		user: string, name: string, next: DiscordCommand, expected: DiscordCommand | null,
		session: string, row: Listing | undefined,
	): Promise<SaveOutcome | undefined> {
		// Discord first. What it refuses is not saved.
		const active = {name, guild: next.guild, removed: false};
		this.applying = active;
		try {
			const receipt = await this.ask(signal => this.keep.publish(
				next.guild, {[name]: next}, [], signal, row && {id: row.id},
			));
			this.checkSession(session);
			const stored = this.get(name) ?? null;
			if (!same(stored, expected)) {
				const restored = typeof receipt === "object"
					&& await this.showStored(name, next, stored, receipt.identity);
				active.removed = !stored && Boolean(restored);
				const warnings = [];
				if (!restored) { warnings.push(`Discord may still show your unsaved edit to /${name}.`); }
				if (row && !row.matches) { warnings.push("The previous Discord listing could not be restored."); }
				return {
					saved: false, stored: this.get(name) ?? null,
					...warnings.length > 0 && {note: warnings.join(" ")},
				};
			}
			this.store(user, name, next);
		} finally {
			this.applying = undefined;
		}
		return undefined;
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
	private async showStored(name: string, published: DiscordCommand, stored: DiscordCommand | null, identity: string) {
		const {guild} = published;
		const here = stored?.guild === guild;
		// The bot rechecks the exact registration before undoing this write by Discord ID.
		return this.ask(signal => this.keep.publish(
			guild, here ? {[name]: stored} : {}, here ? [] : [{name, command: published}],
			signal, {restoreIf: identity},
		)).catch(() => false);
	}

	/** What is left there does nothing: the bot does not answer to it any more. */
	private async takeOff(guild: string, removal: CommandRemoval, session: string): Promise<string | null> {
		try {
			this.checkSession(session);
			await this.ask(signal => this.keep.publish(guild, {}, [removal], signal));
			return null;
		} catch {
			return removalWarning(removal.name);
		}
	}

	private checkSession(session: string) {
		if (session !== this.keep.session()) { throw new ValidationError("The bot changed. Check Discord and retry."); }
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
			this.keep.logger.warn(`[Chat Relay] Could not confirm a Discord command operation:\n${stackOf(err)}`);
			throw new Error("Could not confirm the command with Discord. The controller's log says why.", {cause: err});
		}
		if (!answer.value) {
			throw new ValidationError("The bot is not connected to Discord. Try again when it is.");
		}
		return answer.value;
	}
}
