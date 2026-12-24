import {ValidationError} from "@clusterio/lib";
import {InvalidValue, readCommand, type Commands, type DiscordCommand} from "./discordCommands.js";
import {Serial} from "./serial.js";

// Discord takes 100 for each server.
const MAX_COMMANDS = 50;

export interface BookKeeping {
	read(): unknown;
	write(commands: Commands): void;
	/** Whether the command can run on this instance. */
	serverExists(id: number): boolean;
	/** Add or replace commands on a Discord server and delete others there. False while the bot is not connected. */
	publish(guild: string, wanted: Commands, removed: readonly string[]): Promise<boolean>;
	warn(message: string): unknown;
}

/** The commands that admins saved, here and in Discord. */
export class CommandBook {
	// Two admins who save at once must not both change the same version.
	private readonly saves = new Serial();
	private readonly unusable = new Set<string>();

	constructor(private readonly keep: BookKeeping) {}

	/** Every command that can be used. A config file can hold others, which are named in the log once. */
	all(): Commands {
		const usable: Commands = {};
		for (const [name, raw] of Object.entries(this.keep.read() ?? {})) {
			try {
				usable[name] = readCommand(name, raw);
			} catch (err) {
				if (!(err instanceof InvalidValue)) { throw err; }
				if (!this.unusable.has(name)) {
					this.unusable.add(name);
					this.keep.warn(`[Chat Relay] Ignoring the Discord command ${JSON.stringify(name)}: ${err.message}`);
				}
			}
		}
		return usable;
	}

	/** Save a command, or delete it with null. */
	save(name: string, next: DiscordCommand | null, expected: DiscordCommand | null): Promise<void> {
		return this.saves.run(async () => {
			const commands = this.all();
			const current = Object.hasOwn(commands, name) ? commands[name] : null;
			if (JSON.stringify(current) !== JSON.stringify(expected)) {
				throw new ValidationError("Somebody else changed this command. Reload it before saving.");
			}
			if (next) {
				await this.put(commands, name, next, current);
			} else if (current) {
				// It stops working before Discord is asked, so a failure there leaves nothing that can be used.
				const {[name]: _deleted, ...rest} = commands;
				this.keep.write(rest);
				await this.publish(current.guild, {}, [name]);
			}
		});
	}

	private async put(commands: Commands, name: string, raw: DiscordCommand, current: DiscordCommand | null) {
		let next: DiscordCommand;
		try {
			next = readCommand(name, raw);
		} catch (err) {
			throw err instanceof InvalidValue ? new ValidationError(err.message) : err;
		}
		if (!next.servers.every(id => this.keep.serverExists(id))) {
			throw new ValidationError("Choose servers that exist.");
		}
		if (!current && Object.keys(commands).length >= MAX_COMMANDS) {
			throw new ValidationError(`Expected up to ${MAX_COMMANDS} commands.`);
		}
		// Discord first. What it refuses is not saved.
		await this.publish(next.guild, {[name]: next}, []);
		this.keep.write({...commands, [name]: next});
		if (current && current.guild !== next.guild) { await this.publish(current.guild, {}, [name]); }
	}

	private async publish(guild: string, wanted: Commands, removed: readonly string[]) {
		if (!await this.keep.publish(guild, wanted, removed)) {
			throw new ValidationError("The bot is not connected to Discord, so Discord still shows the old commands.");
		}
	}
}
