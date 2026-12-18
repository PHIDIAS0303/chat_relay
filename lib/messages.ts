import type * as lib from "@clusterio/lib";
import {DEFAULT_TEMPLATE, MAX_TEMPLATE_LENGTH} from "../index.js";
import {TIMESTAMP_STYLES, discordTimestamp, type TimestampStyle} from "./markup.js";

/* The text of what is sent to Discord: chat lines through the template, and notices. */

const CONTENT = "{content}";

/** How `{datetime}` is written without a style of its own: the time of day, `14:32`. */
export const DEFAULT_TIMESTAMP_STYLE: TimestampStyle = "t";

const STYLE = `(?::[${TIMESTAMP_STYLES.join("")}])?`;
export const CLOCK_PREFIX = new RegExp(String.raw`^\{(?:datetime|utctime|utc)${STYLE}\} - `);
export const BOTH_PREFIX = new RegExp(String.raw`^\{(?:utctime|utc)${STYLE}\} UTC - \{datetime${STYLE}\}\n`);
// `{datetime:t}` names one of Discord's styles. With anything else after the colon it is not a placeholder.
export const PLACEHOLDER = new RegExp(
	String.raw`\{(?:(instance_name|content)|(datetime|utctime|utc)(?::([${TIMESTAMP_STYLES.join("")}]))?)\}`,
	"g",
);
// Older saved templates can still render after the server clock was retired.
const LEGACY_CLOCK = new RegExp(String.raw`\{servertime(?=${STYLE}\})`, "g");
/** Textareas count a Windows line ending as one character, including in selection offsets. */
export function normalizeTemplate(text: string) {
	const normalized = text.replace(/\r\n?/g, "\n").replace(LEGACY_CLOCK, "{utctime");

	// Earlier Both presets copied the relative style into the UTC slot as well.
	return normalized.replace(BOTH_PREFIX, prefix => {
		if (!prefix.endsWith("{datetime:R}\n")) {
			return prefix;
		}

		return prefix.replace(/\{(?:utc|utctime):R\}/, "{utctime}");
	});
}

export const WHOLE_PLACEHOLDER = new RegExp(`^${PLACEHOLDER.source}$`);

export type Clock = "datetime" | "utctime" | "utc";

export const DATE_FORMATS: Record<Exclude<TimestampStyle, "R">, Intl.DateTimeFormatOptions> = {
	t: {timeStyle: "short"},
	T: {timeStyle: "medium"},
	d: {dateStyle: "short"},
	D: {dateStyle: "long"},
	f: {dateStyle: "long", timeStyle: "short"},
	F: {dateStyle: "full", timeStyle: "short"},
	s: {dateStyle: "short", timeStyle: "short"},
	S: {dateStyle: "short", timeStyle: "medium"},
};

/** Relative time is independent of the zone and stays live in Discord. */
export function clockText(seconds: number, clock: Clock, style: TimestampStyle): string {
	if (clock === "datetime" || style === "R") {
		return discordTimestamp(seconds, style);
	}

	const format = new Intl.DateTimeFormat("en-GB", {
		...DATE_FORMATS[style], timeZone: "UTC", hourCycle: "h23",
	});

	return format.format(seconds * 1000);
}

export function isPlaceholder(word: string): boolean {
	return WHOLE_PLACEHOLDER.test(word);
}

/** Empty drafts reset to the default. Invalid stored values still have a safe rendering. */
export function validateTemplate(raw: unknown) {
	const text = typeof raw === "string" ? normalizeTemplate(raw) : "";
	let problem: string | undefined;

	if (raw !== null && raw !== undefined && typeof raw !== "string") {
		problem = "The message template must be text.";
	} else if (text.length > MAX_TEMPLATE_LENGTH) {
		problem = `Templates are limited to ${MAX_TEMPLATE_LENGTH} characters.`;
	} else if (text && !text.includes(CONTENT)) {
		problem = "Include {content} in the message template.";
	}

	return {text, problem, effective: problem || !text ? DEFAULT_TEMPLATE : text};
}

// Action lines already start with a bold player, status or autosave label.
// Keep code spans and escaped player text intact when the template bolds the entire line.
const RENDER_PART = new RegExp(String.raw`\*\*\{content\}\*\*|${PLACEHOLDER.source}`, "g");
function boldContent(content: string) {
	const unwrapped = content.replace(/^(:skull: )?\*\*(`[^`]*`|[^*]+?)\*\*/, "$1$2");

	return `**${unwrapped}**`;
}

// A moment as `Date.prototype.toISOString` writes it, or with an offset in place of the Z.
const ISO_MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * When a line was said, as whole seconds since 1970, or null when `stamp` does not say. An
 * instance stamps its lines with `new Date().toISOString()`. One that runs a version from before
 * that wrote its local time without a zone, which names no moment.
 */
export function secondsOf(stamp: unknown): number | null {
	if (typeof stamp !== "string" || !ISO_MOMENT.test(stamp)) {
		return null;
	}

	const milliseconds = Date.parse(stamp);
	return Number.isFinite(milliseconds) ? Math.floor(milliseconds / 1000) : null;
}

/** The template for chat lines. Always has `{content}` in it. */
export class MessageTemplate {
	private constructor(
		private readonly text: string,
		/** True when the configured template was unusable and the default stands in for it. */
		readonly isFallback: boolean,
		readonly problem?: string,
	) {}

	static parse(raw: unknown): MessageTemplate {
		const {text, effective, problem} = validateTemplate(raw);
		return new MessageTemplate(effective, !text || Boolean(problem), problem);
	}

	/**
	 * `seconds` is when the line was said, in whole seconds since 1970. It is sent as a Discord
	 * timestamp, which every reader sees in their own time zone and language.
	 */
	render(instanceName: string, content: string, seconds: number): string {
		// One pass with a replacer function: a `$&` typed by a player is not a pattern, and a
		// `{content}` in a chat line or an instance name is not expanded again. Braces around
		// any other word are left as they are.
		return this.text.replace(RENDER_PART, (match, name: string, clock: Clock, style?: TimestampStyle) => {
			if (match === "**{content}**") {
				return boldContent(content);
			}

			if (name === "content") {
				return content;
			}

			if (name === "instance_name") {
				return instanceName;
			}

			return clockText(seconds, clock, style ?? DEFAULT_TIMESTAMP_STYLE);
		});
	}

	/** Keep the source visible on shared channels even for a content-only template. */
	private notice(kind: "HOST" | "INSTANCE", name: string, status: string, seconds: number) {
		const source = this.text.includes("{instance_name}") ? kind : `${kind} ${name}`;

		return this.render(name, `**${source} ${status}**`, seconds);
	}

	instanceNotice(
		name: string, previous: lib.InstanceStatus | undefined, current: lib.InstanceStatus, seconds: number,
	): string | null {
		if (previous === undefined) {
			return null;
		}

		const status = INSTANCE_NOTICES[`${previous}:${current}`];

		return status ? this.notice("INSTANCE", name, status, seconds) : null;
	}

	hostNotice(name: string, event: HostEvent, seconds: number): string | null {
		const status = HOST_NOTICES[event];

		return status ? this.notice("HOST", name, status, seconds) : null;
	}
}

type StatusChange = `${lib.InstanceStatus}:${lib.InstanceStatus}`;

// Status changes worth a line. A controller or host restart moves instances through
// `unknown`, which is deliberately not here.
const INSTANCE_NOTICES: Partial<Record<StatusChange, string>> = {
	"starting:running": "STARTED",
	"starting:stopped": "FAILED TO START",
	"stopping:stopped": "STOPPED",
	// A crash and `instance kill` are the same status change, so the line claims neither.
	"running:stopped": "STOPPED WITHOUT SHUTTING DOWN",
};

export type HostEvent = "connect" | "drop" | "resume" | "close";

// Every event is decided here. A dropped connection is still a session that can resume,
// so only the start and the end of one get a line.
const HOST_NOTICES: Record<HostEvent, string | null> = {
	connect: "CONNECTED",
	drop: null,
	resume: null,
	close: "DISCONNECTED",
};
