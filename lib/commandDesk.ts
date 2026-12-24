import {TokenBuckets} from "./buckets.js";
import {
	InvalidValue, answerText, commandLine, mayUse, type CommandUser, type CommandValues, type DiscordCommand,
} from "./discordCommands.js";
import {stackOf} from "./diagnostics.js";

/** One use of a command in Discord. */
export interface CommandUse {
	readonly name: string;
	readonly user: CommandUser;
	/** The name of the person in that Discord server, for the log. */
	readonly userName: string;
	/** The instance that was chosen, if there was a choice. */
	readonly server: number | null;
	readonly values: CommandValues;
}

/** What a command needs of the cluster. Read each time, so that a change counts at once. */
export interface CommandCluster {
	command(name: string): DiscordCommand | undefined;
	server(id: number): {readonly name: string, readonly running: boolean} | undefined;
	run(server: number, line: string): Promise<string>;
}

export interface CommandLogger {
	audit(message: string): unknown;
	error(message: string): unknown;
}

// Three at once, then one every ten seconds.
const AT_ONCE = 3;
const PER_SECOND = 0.1;

/** Quoted, because people choose their own name. Without signs that change how the line looks. */
const quoted = (name: string) => JSON.stringify(name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " "));

/** Refused on purpose. The message is what the person in Discord sees. */
class Refusal extends Error {}

/** Decides about each use of a command, and has the game run it. */
export class CommandDesk {
	private readonly uses: TokenBuckets;

	constructor(
		private readonly cluster: CommandCluster, private readonly logger: CommandLogger, now?: () => number,
	) {
		this.uses = new TokenBuckets(AT_ONCE, PER_SECOND, id => {
			this.logger.audit(`[Chat Relay] Discord user ${id} uses commands too fast; ignoring some.`);
		}, now);
	}

	/** Run the command if this person may. Answers with what they see. */
	async use(use: CommandUse): Promise<string> {
		if (!this.uses.take(use.user.id)) { return "Wait a moment before the next command."; }
		const who = `Discord user ${quoted(use.userName)} (${use.user.id})`;
		try {
			const {server, name, line} = this.check(use);
			this.logger.audit(`[Chat Relay] ${who} runs /${use.name} on ${name}: ${line}`);
			const reply = await this.cluster.run(server, line);
			this.logger.audit(`[Chat Relay] ${name} replied to /${use.name}: ${JSON.stringify(reply.slice(0, 200))}`);
			return answerText(reply);
		} catch (err) {
			if (err instanceof Refusal || err instanceof InvalidValue) {
				this.logger.audit(`[Chat Relay] ${who} was refused /${use.name}: ${err.message}`);
				return err.message;
			}
			this.logger.error(`[Chat Relay] /${use.name} from Discord failed:\n${stackOf(err)}`);
			// The game may have run it and lost only the reply.
			return "The game did not answer, so the command may or may not have run. The controller's log says why.";
		}
	}

	private check({name, user, server: chosen, values}: CommandUse) {
		const command = this.cluster.command(name);
		if (!command) { throw new Refusal("This command is not available any more."); }
		if (!command.enabled) { throw new Refusal("This command is turned off."); }
		if (!mayUse(command, user)) { throw new Refusal("You cannot use this command."); }
		const id = chosen ?? (command.servers.length === 1 ? command.servers[0] : null);
		const server = id !== null && command.servers.includes(id) ? this.cluster.server(id) : undefined;
		if (id === null || !server) { throw new Refusal("Choose a server."); }
		if (!server.running) { throw new Refusal(`${server.name} is not running.`); }
		return {server: id, name: server.name, line: commandLine(command, values)};
	}
}
