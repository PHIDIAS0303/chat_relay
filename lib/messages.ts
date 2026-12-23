import type * as lib from "@clusterio/lib";
import {DEFAULT_TEMPLATE, MAX_TEMPLATE_LENGTH} from "../index.js";
import type {EventValues} from "./chatMessages.js";
import {EVENT_PLACEHOLDERS, eventVariables, requiredFields, TEMPLATES, type TemplateKind} from "./templates.js";
import {CHAT_PREFIX} from "./outbound.js";
import {TIMESTAMP_STYLES, discordTimestamp, escapeMarkup, type TimestampStyle} from "./markup.js";

/* The text of what is sent to Discord: chat lines through the template, and notices. */

export interface InstanceDetails {
	version?: string;
	port?: number | null;
	whitelist?: boolean;
	modPack?: string;
}

export const INSTANCE_FIELDS = ["instance_version", "instance_port", "instance_whitelist", "instance_modpack"];

function detail(name: string, instance?: InstanceDetails) {
	switch (name) {
		case "instance_version": return instance?.version;
		case "instance_port": return instance?.port ? String(instance.port) : undefined;
		case "instance_whitelist":
			if (typeof instance?.whitelist === "boolean") { return instance.whitelist ? "Whitelist Only" : "Open"; }
			return undefined;
		case "instance_modpack": return instance?.modPack;
		default: return undefined;
	}
}

/** How `{datetime}` is written without a style of its own: the time of day, `14:32`. */
export const DEFAULT_TIMESTAMP_STYLE: TimestampStyle = "t";

const STYLES = TIMESTAMP_STYLES.join("");
const STYLE = `(?::[${STYLES}])?`;
export const CLOCK_PREFIX = new RegExp(String.raw`^\{(?:datetime|utctime|utc)${STYLE}\} - `);
export const BOTH_PREFIX = new RegExp(String.raw`^\{(?:utctime|utc)${STYLE}\} UTC - \{datetime${STYLE}\}\n`);
// `{datetime:t}` names one of Discord's styles. With anything else after the colon it is not a placeholder.
const NAMES = ["instance_name", "host_name", ...EVENT_PLACEHOLDERS, "content", ...INSTANCE_FIELDS].join("|");
export const PLACEHOLDER = new RegExp(
	String.raw`\{(?:(${NAMES})|(datetime|utctime|utc)(?::([${STYLES}]))?)\}`,
	"g",
);
// Older saved templates can still render after the server clock was retired. See docs/compatibility.md.
const LEGACY_CLOCK = new RegExp(String.raw`\{servertime(?=${STYLE}\})`, "g");
/** Textareas count a Windows line ending as one character, including in selection offsets. */
export function normalizeTemplate(text: string) {
	const normalized = text.replace(/\r\n?/g, "\n").replace(LEGACY_CLOCK, "{utctime");
	// Earlier Both presets copied the relative style into the UTC slot as well.
	return normalized.replace(BOTH_PREFIX, prefix => {
		if (!prefix.endsWith("{datetime:R}\n")) { return prefix; }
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
	if (clock === "datetime" || style === "R") { return discordTimestamp(seconds, style); }
	const format = new Intl.DateTimeFormat("en-GB", {
		...DATE_FORMATS[style], timeZone: "UTC", hourCycle: "h23",
	});
	return format.format(seconds * 1000);
}

export function isPlaceholder(word: string): boolean {
	return WHOLE_PLACEHOLDER.test(word);
}

/**
 * Empty drafts reset to the default. Invalid stored values still have a safe rendering.
 * `kind` is for an event's own template. The shared template always needs `{content}`.
 */
export function validateTemplate(raw: unknown, kind?: TemplateKind) {
	const required = requiredFields(kind);
	const text = typeof raw === "string" ? normalizeTemplate(raw) : "";
	let problem: string | undefined;
	if (raw !== null && raw !== undefined && typeof raw !== "string") {
		problem = "The message template must be text.";
	} else if (text.length > MAX_TEMPLATE_LENGTH) {
		problem = `Templates are limited to ${MAX_TEMPLATE_LENGTH} characters.`;
	} else if (text && !required.some(field => text.includes(field))) {
		problem = required.length > 1
			? `Include ${required.slice(0, -1).join(", ")} or ${required.at(-1)}.`
			: "Include {content} in the message template.";
	}
	return {text, problem, effective: problem || !text ? DEFAULT_TEMPLATE : text};
}

/** An empty or invalid override inherits the shared template, including custom formatting. */
export function validateTemplateOverride(raw: unknown, kind?: TemplateKind) {
	const {text, problem} = validateTemplate(raw, kind);
	return {text, problem, effective: problem ? "" : text};
}

// Action lines already start with a bold player, status or autosave label.
// Keep code spans and escaped player text intact when the template bolds the entire line.
const RENDER_PART = new RegExp(String.raw`\*\*\{content\}\*\*|${PLACEHOLDER.source}`, "g");
/** Discord shows a backslash inside a code span, so nothing is escaped there. A backtick would end it. */
function inCode(template: string, at: number) {
	return template.slice(0, at).split("`").length % 2 === 0 && template.includes("`", at);
}
function boldContent(content: string) {
	const unwrapped = content.replace(/^\*\*(`[^`]*`|[^*]+?)\*\*/, "$1");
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
	if (typeof stamp !== "string" || !ISO_MOMENT.test(stamp)) { return null; }

	const milliseconds = Date.parse(stamp);
	return Number.isFinite(milliseconds) ? Math.floor(milliseconds / 1000) : null;
}

/** The template for one line. Has `{content}` in it, or a variable of its event. */
export class MessageTemplate {
	private constructor(
		private readonly text: string,
		/** True when the configured template was unusable and the default stands in for it. */
		readonly isFallback: boolean,
		private readonly hostName: string | undefined,
		private readonly playerChat: string,
		private readonly instance?: InstanceDetails,
		readonly problem?: string,
		private readonly variables?: Readonly<Record<string, string>>,
	) {}

	static parse(raw: unknown, options: {hostName?: string, playerChat?: unknown, instance?: InstanceDetails} = {}) {
		const {text, effective, problem} = validateTemplate(raw);
		return new MessageTemplate(effective, !text || Boolean(problem), options.hostName,
			validateTemplateOverride(options.playerChat).effective, options.instance, problem);
	}

	/**
	 * An event's own template, or the shared one. An older host does not report every value. A
	 * template that needs a missing one gives way to the shared template, which has the sentence.
	 */
	static forEvent(
		kind: TemplateKind, shared: unknown, override: unknown,
		options: {hostName?: string, instance?: InstanceDetails, values?: EventValues},
	) {
		// Only player chat needs to retain the shared format when the sender is missing.
		if (kind === "CHAT") { return MessageTemplate.parse(shared, {...options, playerChat: override}); }

		const {effective} = validateTemplateOverride(override, kind);
		const variables = eventVariables(kind, options.values);
		const missing = TEMPLATES[kind].placeholders.some(name => (
			effective.includes(`{${name}}`) && !Object.hasOwn(variables, name)
		));
		if (!effective || missing) { return MessageTemplate.parse(shared, options); }
		return new MessageTemplate(effective, false, options.hostName, "", options.instance, undefined, variables);
	}

	/** The instance already escaped the body. Split only after item and GPS processing. */
	renderChat(instanceName: string, line: string, seconds: number) {
		const sender = this.playerChat && CHAT_PREFIX.exec(line);
		if (!sender) { return this.render(instanceName, line, seconds); }
		const content = this.playerChat.includes("{user}") ? line.slice(sender[0].length) : line;
		return this.interpolate(this.playerChat, instanceName, content, seconds, {user: sender[1]});
	}

	/**
	 * `seconds` is when the line was said, in whole seconds since 1970. It is sent as a Discord
	 * timestamp, which every reader sees in their own time zone and language.
	 */
	render(instanceName: string, content: string, seconds: number): string {
		return this.interpolate(this.text, instanceName, content, seconds);
	}

	private interpolate(
		template: string, instanceName: string, content: string, seconds: number,
		values = this.variables, host = this.hostName,
		instance: InstanceDetails | null | undefined = this.instance,
	) {
		// One pass with a replacer function: a `$&` typed by a player is not a pattern, and a
		// `{content}` in a chat line or an instance name is not expanded again. Braces around
		// any other word are left as they are.
		return template.replace(RENDER_PART, (
			match, name: string, clock: Clock, style: TimestampStyle | undefined, at: number,
		) => {
			if (match === "**{content}**") { return boldContent(content); }
			if (name === "content") { return content; }
			if (name === "instance_name") { return instanceName; }
			if (name === "host_name") { return escapeMarkup(host || "Unassigned"); }
			if (EVENT_PLACEHOLDERS.has(name)) {
				if (!values || !Object.hasOwn(values, name)) { return match; }
				return inCode(template, at) ? values[name].replace(/`/g, "") : escapeMarkup(values[name]);
			}
			if (name) { return escapeMarkup(detail(name, instance ?? undefined)?.trim() || "Unknown"); }
			return clockText(seconds, clock, style ?? DEFAULT_TIMESTAMP_STYLE);
		});
	}

	/** Keep the source visible on shared channels even for a content-only template. */
	private notice(kind: "HOST" | "INSTANCE", name: string, status: string, seconds: number) {
		const named = this.text.includes("{instance_name}") || (kind === "HOST" && this.text.includes("{host_name}"));
		const source = named ? kind : `${kind} ${name}`;
		return this.interpolate(this.text, name, `**${source} ${status}**`, seconds, undefined,
			kind === "HOST" ? name : this.hostName, kind === "HOST" ? null : this.instance);
	}

	instanceNotice(
		name: string, previous: lib.InstanceStatus | undefined, current: lib.InstanceStatus, seconds: number,
	): string | null {
		if (previous === undefined) { return null; }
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
