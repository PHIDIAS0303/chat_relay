import type {Achievement, ChatKind} from "../index.js";
import {escapeMarkup} from "./markup.js";

export interface OutboundLine {
	kind: ChatKind;
	message: string;
	achievement?: Achievement;
	technology?: string;
}

/* What an instance sends to the controller: the lines of its game, and the queue they wait in. */

// A blueprint that is linked in chat is a long string of its own.
const BLUEPRINT_TAG = /\[special-item=.*?\]/g;

function playerCode(name: string): string {
	return `\`${name.replace(/[`\r\n]/g, "") || "Player"}\``;
}

function nameSpan(name: string): string {
	return `**${playerCode(name)}**`;
}

export function deathLine(player: string, cause?: string, killer?: string): OutboundLine {
	const entity = escapeMarkup((cause ?? "").replace(/[-_\r\n]+/g, " ").trim());
	const article = /^[aeiou]/i.test(entity) ? "an" : "a";
	const by = killer ? playerCode(killer) : entity && `${article} ${entity}`;
	const message = by ? `was killed by ${by}.` : "died.";
	return {kind: "DEATH", message: `${nameSpan(player)} ${message} 💀`};
}

export function achievementLine(player: string, achievement: Achievement): OutboundLine {
	return {kind: "ACHIEVEMENT", message: `${nameSpan(player)} unlocked an achievement! 🏆`, achievement};
}

export function rocketLine(count: number): OutboundLine {
	return {kind: "ROCKET", message: count === 1 ? "1 rocket launched" : `${count} rockets launched`};
}

export function researchLine(technology: string, level?: number): OutboundLine {
	// Prototype names are stable strings. LocalisedString values can be Lua tables.
	const base = level === undefined ? technology : technology.replace(/-\d+$/, "");
	const name = escapeMarkup(base.replace(/[-_]+/g, " ").replace(/^./, first => first.toUpperCase()));
	const suffix = level === undefined ? "" : ` at level ${level}`;
	return {kind: "RESEARCH", technology, message: `${name}${suffix} has been researched`};
}

export function presenceLine(
	kind: "JOIN" | "LEAVE" | "KICK", player: string, action: string, online: number,
): OutboundLine {
	return {kind, message: `${nameSpan(player)} ${escapeMarkup(action)} · ${online} online`};
}

/**
 * The line for something a player did, or null for an action that is not relayed. `message` is
 * what Factorio wrote for the action: `Ada: hello` for chat, `Ada joined the game` for a join.
 * What the player typed is escaped, so Discord shows it as typed.
 */
export function actionLine(action: string, message: string, playersOnline: ReadonlySet<string>): OutboundLine | null {
	const text = message.trim();

	if (action === "CHAT" || action === "SHOUT") {
		const colon = text.indexOf(":");
		const name = colon === -1 ? text : text.slice(0, colon);
		const said = colon === -1 ? "" : text.slice(colon + 1).trim();

		const content = escapeMarkup(said.replace(BLUEPRINT_TAG, "<blueprint>"));
		return {kind: "CHAT", message: `${nameSpan(name)}: ${content}`};
	}

	if (action === "JOIN" || action === "LEAVE" || action === "KICK") {
		const space = text.indexOf(" ");
		const name = space === -1 ? text : text.slice(0, space);
		const did = space === -1 ? "" : text.slice(space + 1).trim();
		// The host can update the roster before or after the log line. Count everyone
		// else, then include this player only if they are joining.
		const others = playersOnline.size - (playersOnline.has(name) ? 1 : 0);
		const count = action === "JOIN" ? others + 1 : others;

		return presenceLine(action, name, did, count);
	}

	return null;
}

/** Older server events supply the basename. The newer instance hook includes .zip. */
export function autosaveLine(name: string): string {
	const base = name.split(/[\\/]/).pop()!.replace(/[`\r\n]/g, "").replace(/\.zip$/i, "");
	return `:floppy_disk: \`${base}.zip\``;
}

/** What the queue tells its owner, for the log. */
export interface QueueReport {
	/** A line could not be sent. It stays first in the queue. */
	failed(err: unknown): void;
	/** The queue is full for the first time since it was last emptied: the oldest lines go from here on. */
	full(limit: number): void;
	/** The queue was emptied after it had been full. `count` lines were dropped in between. */
	dropped(count: number): void;
}

/**
 * The lines that wait to be sent, in the order they were said. While the controller cannot be
 * reached they wait here, up to `limit` of them: past that the oldest is dropped, so an outage
 * does not grow the queue without end or post hours of old chat when it is over.
 */
export class OutboundQueue<Line> {
	private readonly lines: Line[] = [];
	private flushing = false;
	private droppedCount = 0;

	constructor(
		private readonly limit: number,
		/** Sends one line. It may throw, or reject, when the line could not be sent. */
		private readonly send: (line: Line) => unknown,
		private readonly connected: () => boolean,
		private readonly report: QueueReport,
	) {}

	get length(): number {
		return this.lines.length;
	}

	push(line: Line): void {
		while (this.lines.length >= this.limit) {
			this.lines.shift();
			if (this.droppedCount === 0) { this.report.full(this.limit); }
			this.droppedCount += 1;
		}

		this.lines.push(line);
	}

	/** Send what is waiting, oldest first, until the queue is empty or a line cannot be sent. */
	async flush(): Promise<void> {
		if (this.flushing || !this.connected()) { return; }

		this.flushing = true;

		try {
			while (this.connected()) {
				// Taken off before it is sent: a line that is pushed meanwhile can then only drop
				// lines that still wait, and never the one that is on its way.
				const line = this.lines.shift();
				if (line === undefined) { break; }

				try {
					await this.send(line);
				} catch (err) {
					this.lines.unshift(line);
					this.report.failed(err);
					return;
				}
			}

			if (this.lines.length === 0 && this.droppedCount > 0) {
				this.report.dropped(this.droppedCount);
				this.droppedCount = 0;
			}
		} finally {
			this.flushing = false;
		}
	}
}
