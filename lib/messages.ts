import type * as lib from "@clusterio/lib";
import {DEFAULT_TEMPLATE, MAX_TEMPLATE_LENGTH} from "../index.js";
import {BASE_FIELDS, BASE_VARIABLES, type InstanceDetails} from "./baseVariables.js";
import type {EventValues} from "./chatMessages.js";
import {requiredText} from "./notices.js";
import {
	EVENT_PLACEHOLDERS, eventVariables, namesSource, requiredVariables, TEMPLATES, type TemplateKind,
} from "./templates.js";
import {ownVariables, pluginText, type PluginValue} from "./pluginTemplates.js";
import {decodeOverride, encodeOverride} from "./templateMode.js";
import {CHAT_PREFIX} from "./outbound.js";
import {
	TIMESTAMP_STYLES, discordTimestamp, escapeLineStart, escapeMarkup, escapeServerName, type TimestampStyle,
} from "./markup.js";
import {oneLine} from "./oneLine.js";

/* The text of what is sent to Discord: chat lines through the template, and notices. */

export type {InstanceDetails} from "./baseVariables.js";

/** How `{datetime}` is written without a style of its own: the time of day, `14:32`. */
export const DEFAULT_TIMESTAMP_STYLE: TimestampStyle = "t";

const STYLES = TIMESTAMP_STYLES.join("");
const STYLE = `(?::[${STYLES}])?`;
export const CLOCK_PREFIX = new RegExp(String.raw`^\{(?:datetime|utctime|utc)${STYLE}\} - `);
export const BOTH_PREFIX = new RegExp(String.raw`^\{(?:utctime|utc)${STYLE}\} UTC - \{datetime${STYLE}\}\n`);
// `{datetime:t}` names one of Discord's styles. With anything else after the colon it is not a placeholder.
const NAMES = [...BASE_FIELDS, ...EVENT_PLACEHOLDERS].join("|");
export const PLACEHOLDER = new RegExp(
	String.raw`\{(?:(${NAMES}|[a-z][a-z0-9_]{0,63}\.[a-z][a-z0-9_]{0,63})|(datetime|utctime|utc)(?::([${STYLES}]))?)\}`,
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
	const own = requiredVariables(kind);
	const text = typeof raw === "string" ? normalizeTemplate(raw) : "";
	let problem: string | undefined;
	if (raw !== null && raw !== undefined && typeof raw !== "string") {
		problem = "The message template must be text.";
	} else if (text.length > MAX_TEMPLATE_LENGTH) {
		problem = `Templates are limited to ${MAX_TEMPLATE_LENGTH} characters.`;
	} else if (text && !["content", ...own].some(name => text.includes(`{${name}}`))) {
		problem = `Include ${requiredText(own)}${own.length ? "" : " in the message template"}.`;
	}
	return {text, problem, effective: problem || !text ? DEFAULT_TEMPLATE : text};
}

/** An empty or invalid override inherits the shared template, including custom formatting. */
export function validateTemplateOverride(raw: unknown, kind?: TemplateKind) {
	const decoded = typeof raw === "string" ? decodeOverride(raw) : null;
	const {text, problem} = validateTemplate(decoded?.text ?? raw, kind);
	const wrapped = decoded?.wrapped ?? true;
	return {text, wrapped, problem, effective: problem ? "" : encodeOverride(text, wrapped)};
}

// Action lines already start with a bold player, status or autosave label.
// Keep code spans and escaped player text intact when the template bolds the entire line.
const RENDER_PART = new RegExp(String.raw`\*\*\{content\}\*\*|${PLACEHOLDER.source}`, "g");
/**
 * Discord shows a backslash inside a code span, so nothing is escaped there. A backtick would end it. The message can
 * hold one, so from a span with `{content}` on, nobody knows where code ends and values are escaped all the same.
 */
function inCode(template: string, at: number, stripInnerCode = false) {
	const unescaped = (text: string) => text.replace(/\\[^]/g, "");
	const before = unescaped(template.slice(0, at)).split("`");
	const after = unescaped(template.slice(at)).split("`");
	const spans = [...before.filter((_text, index) => index % 2), after[0]];
	return before.length % 2 === 0 && after.length > 1
		&& (stripInnerCode || !spans.some(text => text.includes("{content}")));
}
// An admin chose these names, so they can have custom Discord emojis.
const SERVER_NAMES = new Set(["instance_name", "host_name", "from_instance", "to_instance"]);
type Variables = Readonly<Record<string, string | PluginValue>>;

// Only link syntax written literally by the admin is trusted. Split it with a temporary separator that plugin
// definitions and values cannot supply. Check all other links after substitution and bold unwrapping.
const keepAdminLinks = (text: string) => text.replace(/:\/\/|www(?=\.)|\.gg|\/invite|\]\(/gi,
	part => `${part.slice(0, -1)}\0${part.slice(-1)}`);

const withoutLinks = (text: string) => text.replace(
	/(\\.|`[^`]*`)|(?<=:\/)(?=\/)|(?<=www)(?=\.)|(?=\.gg)|(?=\/invite)|(?<=\])(?=\()/gi,
	(_match, kept?: string) => kept ?? "\\",
).replaceAll("\0", "");

/** An event of another plugin, ready to be worded. `values` are named `plugin.x`. */

export interface EventMessage {
	readonly template: string;
	readonly override?: string;
	readonly values: Readonly<Record<string, PluginValue>>;
}

function variableText(value: string | PluginValue, code: boolean, name = "") {
	if (name === "filename" && typeof value === "string") {
		const filename = value.replace(/[`\r\n]/g, "") || " ";
		return code ? filename : `\`${filename}\``;
	}
	// A blank would join the backticks around it, and the code would end somewhere else.
	if (code) { return (typeof value === "string" ? value : value.label).replace(/`/g, "") || " "; }
	if (typeof value === "string") { return SERVER_NAMES.has(name) ? escapeServerName(value) : escapeMarkup(value); }
	const label = pluginText(value.label);
	return value.icon ? `${value.icon} ${label}` : label;
}

function boldContent(content: string) {
	// A body may emphasize more than the opening player name. Leave literal stars alone.
	const unwrapped = content.replace(/\\.|`[^`]*`|\*\*/g, mark => (mark === "**" ? "" : mark));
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
		private readonly variables?: Variables,
		private readonly layout?: string,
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

		const {text, wrapped, problem} = validateTemplateOverride(override, kind);
		const variables = eventVariables(kind, options.values);
		const missing = TEMPLATES[kind].placeholders.some(name => (
			text.includes(`{${name}}`) && name !== "status" && !Object.hasOwn(variables, name)
		));
		if (!text || problem || missing) { return MessageTemplate.parse(shared, options); }
		const layout = wrapped ? validateTemplate(shared).effective : undefined;
		let body = text;
		// A layout can stop naming the source after someone has edited the default status wording.
		if ((kind === "HOST" || kind === "INSTANCE") && !namesSource(kind, layout)
			&& !namesSource(kind, text) && !text.includes("{content}")) {
			const source = kind === "HOST" ? "{host_name}" : "{instance_name}";
			const label = new RegExp(String.raw`(?<![\p{L}\p{N}_])${kind} \{status\}`, "u");
			body = text.replace(label, `${kind} ${source} {status}`);
		}
		// A player's name has inline code in the death sentence. {cause} alone remains plain text.
		if (kind === "DEATH" && options.values?.killedByPlayer && variables.cause) {
			body = text.replace(/\{death_action\}/g, (word, at) => (
				inCode(text, at) ? word : "was killed by `{cause}`"
			));
		}
		return new MessageTemplate(body, false, options.hostName, "", options.instance, undefined, variables, layout);
	}

	static forPlugin(
		shared: unknown, override: string | null,
		options: {hostName?: string, instance?: InstanceDetails, values: Variables},
	) {
		const {text, wrapped} = decodeOverride(override);
		if (!text || text.length > MAX_TEMPLATE_LENGTH) { return MessageTemplate.parse(shared, options); }
		return new MessageTemplate(ownVariables(text, options.values), false, options.hostName, "", options.instance,
			undefined, options.values, wrapped ? validateTemplate(shared).effective : undefined);
	}

	/** A plugin's event: its default wording is what `{content}` stands for, and the admin's wording may replace it. */
	static renderEvent(
		shared: unknown, {template, override, values}: EventMessage,
		{instanceName, seconds, ...context}: {
			instanceName: string, seconds: number, hostName?: string, instance?: InstanceDetails,
		},
	) {
		const options = {...context, values};
		const content = MessageTemplate.forPlugin("{content}", template, options).render(instanceName, "", seconds);
		const wording = MessageTemplate.forPlugin(shared, override ?? null, options);
		return wording.renderPlugin(instanceName, content, seconds);
	}

	/** Apply the admin's wording to a plugin's sentence, with the same code and link handling in the preview. */
	renderPlugin(instanceName: string, content: string, seconds: number) {
		const apply = (text: string, body: string, fields?: Variables) => this.interpolate(
			keepAdminLinks(text), instanceName, body, seconds, fields, this.hostName, this.instance, true,
		);
		const body = apply(this.text, content, this.variables);
		return withoutLinks(this.layout ? apply(this.layout, body, {}) : body);
	}

	/** Annotate only actual substitutions in a preview copy, after validation and before interpolation. */
	markPreview(key: string, marker: string) {
		const mark = (text: string) => text.replace(RENDER_PART, (part, name, clock) => {
			const field = name ?? (clock === "utc" ? "utctime" : clock) ?? "content";
			return field === key ? marker + part + marker : part;
		});
		const chat = decodeOverride(this.playerChat);
		// The layout's content slot contains the entire event, not the original sentence inside it.
		const layout = (text: string) => (key === "content" ? text : mark(text));
		return new MessageTemplate(this.playerChat ? layout(this.text) : mark(this.text), this.isFallback,
			this.hostName, encodeOverride(mark(chat.text), chat.wrapped), this.instance, this.problem,
			this.variables, this.layout && layout(this.layout));
	}

	/** The instance already escaped the body. Split only after item and GPS processing. */
	renderChat(instanceName: string, line: string, seconds: number) {
		const sender = this.playerChat && CHAT_PREFIX.exec(line);
		if (!sender) { return this.render(instanceName, line, seconds); }
		const {text, wrapped} = decodeOverride(this.playerChat);
		// The host sees the whole line. What stood before the mark can be gone now, such as a map ping that is off.
		const content = text.includes("{user}") ? escapeLineStart(line.slice(sender[0].length)) : line;
		const body = this.interpolate(text, instanceName, content, seconds, {user: sender[1]});
		return wrapped ? this.render(instanceName, body, seconds) : body;
	}

	/**
	 * `seconds` is when the line was said, in whole seconds since 1970. It is sent as a Discord
	 * timestamp, which every reader sees in their own time zone and language.
	 */
	render(instanceName: string, content: string, seconds: number): string {
		return this.compose(instanceName, content, seconds);
	}

	private compose(name: string, content: string, seconds: number, host = this.hostName,
		instance: InstanceDetails | null | undefined = this.instance, values = this.variables) {
		const body = this.interpolate(this.text, name, content, seconds, values, host, instance);
		// Treat the result as an opaque value. The layout cannot read event-specific variables.
		return this.layout ? this.interpolate(this.layout, name, body, seconds, {}, host, instance) : body;
	}

	private interpolate(
		template: string, instanceName: string, content: string, seconds: number,
		values = this.variables, host = this.hostName,
		instance: InstanceDetails | null | undefined = this.instance,
		pluginEvent = false,
	) {
		// One pass with a replacer function: a `$&` typed by a player is not a pattern, and a
		// `{content}` in a chat line or an instance name is not expanded again. Braces around
		// any other word are left as they are.
		return template.replace(RENDER_PART, (
			match, name: string, clock: Clock, style: TimestampStyle | undefined, at: number,
		) => {
			if (name === "content" || match === "**{content}**") {
				// An outer code span owns the backticks. Inner ones would turn its contents back into markup.
				if (pluginEvent && inCode(template, at, true)) { return content.replace(/\\?`/g, "") || " "; }
				return name === "content" ? content : boldContent(content);
			}
			if (name?.startsWith("plugin.") || EVENT_PLACEHOLDERS.has(name)) {
				if (!values || !Object.hasOwn(values, name)) { return match; }
				return variableText(values[name], inCode(template, at), name);
			}
			// A plugin that is gone or has nothing to say leaves a blank.
			if (name?.includes(".")) {
				return variableText({label: instance?.shared?.(name) ?? ""}, inCode(template, at));
			}
			const base = BASE_VARIABLES.get(name)?.text;
			if (base) {
				const text = oneLine(base({instanceName, hostName: host, instance}));
				return variableText(text, inCode(template, at), name);
			}
			return clockText(seconds, clock, style ?? DEFAULT_TIMESTAMP_STYLE);
		});
	}

	/** Keep the source visible on shared channels even for a content-only template. */
	private notice(kind: "HOST" | "INSTANCE", name: string, status: string, seconds: number) {
		const named = namesSource(kind, this.text) || namesSource(kind, this.layout);
		const source = named ? kind : `${kind} ${escapeServerName(oneLine(name))}`;
		return this.compose(name, `**${source} ${status}**`, seconds,
			kind === "HOST" ? name : this.hostName, kind === "HOST" ? null : this.instance,
			this.variables && {...this.variables, status});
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
