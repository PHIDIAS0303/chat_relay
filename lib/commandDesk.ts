import {timeout} from "@clusterio/lib";
import {TokenBuckets} from "./buckets.js";
import {
	InvalidValue, answersText, answerText, commandLine, mayUse,
	type CommandUser, type CommandValues, type DiscordCommand,
} from "./discordCommands.js";
import {stackOf} from "./diagnostics.js";

/** What somebody chooses in Discord to run a command on all of its servers. */
export const ALL_SERVERS = "all";

/** One use of a command in Discord. */
export interface CommandUse {
	readonly name: string;
	readonly user: CommandUser;
	/** The name of the person in that Discord server, for the log. */
	readonly userName: string;
	/** The instance that was chosen, if there was a choice. */
	readonly server: number | typeof ALL_SERVERS | null;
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

// Clusterio waits 200 seconds for a game. Somebody in Discord would try again long before that.
const GAME_PATIENCE_MS = 30_000;

/** A name that somebody chose, without signs that change how the line around it looks. */
const onOneLine = (name: string) => name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ");

/** Refused on purpose. The message is what the person in Discord sees. */
class Refusal extends Error {}

const NO_REPLY = "The game did not answer, so the command may or may not have run. The controller's log says why.";

type Target = {readonly id: number} & NonNullable<ReturnType<CommandCluster["server"]>>;

function chosenServers({servers, allServers}: DiscordCommand, chosen: CommandUse["server"]): readonly number[] {
	if (chosen === ALL_SERVERS) { return allServers ? servers : []; }
	if (chosen === null) { return servers.length === 1 ? servers : []; }
	return servers.filter(id => id === chosen);
}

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
		const who = `Discord user ${JSON.stringify(onOneLine(use.userName))} (${use.user.id})`;
		try {
			const {line, servers} = this.check(use);
			const answers = await Promise.all(servers.map(async server => ({
				server: server.name,
				reply: server.running ? await this.run(who, use.name, server, line) : "not running",
			})));
			if (use.server === ALL_SERVERS) {
				return answersText(answers.map(({server, reply}) => ({server, reply: reply ?? NO_REPLY})));
			}
			return answers[0].reply === null ? NO_REPLY : answerText(answers[0].reply);
		} catch (err) {
			if (!(err instanceof Refusal || err instanceof InvalidValue)) { throw err; }
			this.logger.audit(`[Chat Relay] ${who} was refused /${use.name}: ${err.message}`);
			return err.message;
		}
	}

	/** Null when no reply came. The game may have run it and lost only the reply. */
	private async run(who: string, command: string, {id, name}: Target, line: string): Promise<string | null> {
		this.logger.audit(`[Chat Relay] ${who} runs /${command} on ${name}: ${line}`);
		try {
			const reply = await timeout<string | null>(this.cluster.run(id, line), GAME_PATIENCE_MS, null);
			if (reply === null) { throw new Error("The game did not answer in time"); }
			this.logger.audit(`[Chat Relay] ${name} replied to /${command}: ${JSON.stringify(reply.slice(0, 200))}`);
			return reply;
		} catch (err) {
			this.logger.error(`[Chat Relay] /${command} from Discord failed on ${name}:\n${stackOf(err)}`);
			return null;
		}
	}

	private check({name, user, server: chosen, values}: CommandUse): {line: string, servers: Target[]} {
		const command = this.cluster.command(name);
		if (!command) { throw new Refusal("This command is not available any more."); }
		if (!command.enabled) { throw new Refusal("This command is turned off."); }
		if (!mayUse(command, user)) { throw new Refusal("You cannot use this command."); }
		const servers = chosenServers(command, chosen).flatMap(id => {
			const server = this.cluster.server(id);
			return server ? [{id, running: server.running, name: onOneLine(server.name)}] : [];
		});
		if (!servers.length) { throw new Refusal("Choose a server."); }
		if (!servers.some(({running}) => running)) {
			throw new Refusal(servers.length === 1 ? `${servers[0].name} is not running.` : "No server is running.");
		}
		return {servers, line: commandLine(command, values)};
	}
}
