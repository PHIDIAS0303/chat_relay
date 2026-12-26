import type {InstanceRecord} from "@clusterio/controller";
import {BASE_VARIABLES, isBaseVariable} from "./baseVariables.js";
import {MessageTemplate, WHOLE_PLACEHOLDER, type EventMessage} from "./messages.js";
import {MAX_TEMPLATE_LENGTH} from "./notices.js";
import {oneLine} from "./oneLine.js";
import {formatCount} from "./outbound.js";
import type {ChatRelay, EventDefaults, EventDefinition, Send} from "./pluginApi.js";
import {pluginValues} from "./pluginTemplates.js";
import {validName, type Choices} from "./pluginSettings.js";
import type {Target} from "./sides.js";

/* Checks what another plugin offers as `chatRelay`. Its shape is in pluginApi.ts. */

/** The guide's table of limits is generated from these. */
export const LIMITS = {
	events: 32, variables: 8, shared: 16, value: 100, template: MAX_TEMPLATE_LENGTH, label: 64, description: 200,
	burst: 5, perSecond: 1,
} as const;
// More than enough to fill a value after invisible characters are dropped.
const MAX_READ = 1000;
const MAX_EXAMPLE = 512;

export interface PluginEvent {
	subscribe: (send: Send<unknown>) => unknown;
	template: string;
	variables: Readonly<Record<string, (data: unknown) => unknown>>;
	label: string;
	description: string;
	/** Shown in the dashboard. */
	examples: Readonly<Record<string, string>>;
	/** The default sentence with the examples and the time now. */
	sample: () => string;
	/** The author's choice, or nothing when the event starts off. */
	initial?: Choices[string];
}

/** The message is ours, so it is safe to log. What the other plugin throws is not. */
export class DefinitionError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Short display text without links, file paths or control characters. */
export function plain(value: string) {
	return value.length <= 200 && value.trim().length > 0
		&& !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\/]|\w+:\/|www\.|discord\.gg/iu.test(value);
}

/** Unlike `plain`, this allows a slash between words or before a number, as in `AC/DC` and `5 /10`. */
const LINK_OR_PATH = /\w:\/|www\.|discord\.gg|discord(?:app)?\.com\/invite|\\|(?:^|[^\p{L}\p{M}\p{N}%+])\/[^\s\d]/iu;

// How the game marks coloured and styled text. Its closing tag would look like a path.
const STYLE_TAG = /\[\/?(?:color|font)(?:=[^\]]*)?\]/gi;

/** Shorten text without leaving half of an emoji. */
const cut = (text: string, length: number) => text.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");

/** A value as people read it. Null when it cannot be shown. */
function display(value: unknown): string | null {
	if (value === undefined || value === null) { return ""; }
	if (typeof value === "number" && !Number.isFinite(value)) { return null; }
	if (typeof value !== "number" && typeof value !== "string") { return null; }
	const raw = typeof value === "number" ? formatCount.format(value) : cut(value, MAX_READ);
	// Keep emoji joins and their text / emoji presentation selectors.
	const visible = raw.replace(/\s+/g, " ").replace(/(?![\u200d\ufe0e\ufe0f])[\p{Cc}\p{Cf}\p{DI}\u2800]/gu, "");
	const text = visible.replace(STYLE_TAG, "").trim();
	if (LINK_OR_PATH.test(text)) { return null; }
	if (text.length <= LIMITS.value) { return text; }
	return `${cut(text, LIMITS.value - 1)}…`;
}

/** An async function returns too late to be used. Without this, its failure would stop the controller. */
function settled(value: unknown) {
	if (value && typeof (value as {then?: unknown}).then === "function") { Promise.resolve(value).catch(() => {}); }
	return value;
}

/** Every variable of an event. A function that fails leaves a blank, and the message is still sent. */
export function readVariables(
	{variables}: Pick<PluginEvent, "variables">, data: unknown, failed: (name: string) => void,
) {
	return Object.fromEntries(Object.entries(variables).map(([name, read]) => {
		let text: string | null = null;
		try { text = display(settled(read(data))); } catch { /* Reported below, without the other plugin's text. */ }
		if (text === null) { failed(name); }
		return [name, text ?? ""];
	}));
}

/**
 * What could imitate a line of somebody else. An admin's own wording may still have it. After a release this can
 * allow more, but not less. A link made of several values is caught in the finished text (lib/messages.ts).
 */
const NOT_IN_A_TEMPLATE: readonly (readonly [what: string, pattern: RegExp])[] = [
	["a line break", /[\r\n\p{Zl}\p{Zp}]/u],
	// Values are filled in later, so half of a link or a mention is enough.
	["a link", /\/\/|\]\(|www\.|discord\.gg|discord(?:app)?\.com\/invite/i],
	["a mention", /<(?:[@#:/]|a:|id:)|@(?:everyone|here)\b/],
	// A value is escaped, but a backslash before it would undo that.
	["a variable after < or a backslash", /<(?:a|id?)?\{|\\\{/],
	["a control character", /\p{Cc}/u],
	// They make it unclear where code ends, and a value in code is not escaped.
	["doubled backticks", /``/],
	["a backtick without a partner", /\\`|^(?:[^`]*`[^`]*`)*[^`]*`[^`]*$/],
	// Emojis and some scripts need the ones that are left out here, but never many in a row.
	["a hidden character", /(?![\u200c-\u200f\ufe0e\ufe0f])[\p{Cf}\p{DI}\u2800]/u],
	["a row of joining characters", /[\u200c-\u200f\ufe0e\ufe0f]{3}/u],
];
/** The flags of England, Scotland and Wales are a black flag, five hidden letters and a hidden end. */
const REGION_FLAG = new RegExp(["gbeng", "gbsct", "gbwls"].map(region => (
	`\u{1f3f4}${region.replace(/./g, letter => String.fromCodePoint(0xe0000 + letter.charCodeAt(0)))}\u{e007f}`
)).join("|"), "gu");

/** The names a template uses beside the base variables. */
function templateNames(template: unknown) {
	if (typeof template !== "string" || !template.trim()) { throw new DefinitionError("needs a template"); }
	if (template.length > LIMITS.template) {
		throw new DefinitionError(`has a template over ${LIMITS.template} characters`);
	}
	const checked = template.replace(REGION_FLAG, "\u{1f3f4}");
	// An admin's bold wording around the text takes its own stars out, also two with only a blank value between.
	const plainText = checked.replace(/(`[^`]*`)|\*/g, (_star, code?: string) => code ?? "");
	for (const [what, pattern] of NOT_IN_A_TEMPLATE) {
		if (pattern.test(checked) || pattern.test(plainText)) {
			throw new DefinitionError(`has ${what} in its template`);
		}
	}
	const words = [...template.matchAll(/\{([^{}]*)\}/g)];
	if (words.length > LIMITS.variables) {
		throw new DefinitionError(`uses more than ${LIMITS.variables} variables in its template`);
	}
	return words.flatMap(([word, name]) => {
		if (WHOLE_PLACEHOLDER.exec(word)?.[2] || (name !== "content" && BASE_VARIABLES.has(name))) { return []; }
		if (isBaseVariable(name) || !validName(name)) {
			throw new DefinitionError(`uses ${oneLine(word)} in its template, which cannot be a variable`);
		}
		return [name];
	});
}

/** A name that the template uses without a function is a field of the data. */
function field(name: string) {
	return (data: unknown) => {
		if (!isRecord(data) || !(name in data)) { throw new Error("Missing field"); }
		return data[name];
	};
}

function readers(raw: unknown = {}, names: string[]): PluginEvent["variables"] {
	if (!isRecord(raw)) { throw new DefinitionError("needs an object of variables"); }
	const own = Object.entries(raw);
	for (const [name, read] of own) {
		if (!validName(name)) {
			throw new DefinitionError("has a variable name that is reserved or not lower_snake_case");
		}
		if (isBaseVariable(name)) {
			throw new DefinitionError(`cannot reuse {${name}}, which every template already has`);
		}
		if (typeof read !== "function") { throw new DefinitionError(`needs a function for {${name}}`); }
	}
	const variables = Object.fromEntries([...names.map(name => [name, field(name)] as const), ...own]);
	if (Object.keys(variables).length > LIMITS.variables) {
		throw new DefinitionError(`has more than ${LIMITS.variables} variables`);
	}
	return variables as PluginEvent["variables"];
}

function wording(raw: unknown, fallback: string, option: string, limit: number) {
	if (raw === undefined || raw === "") { return fallback; }
	if (typeof raw !== "string" || raw.length > limit || !plain(raw)) {
		throw new DefinitionError(`needs a ${option} of plain text, up to ${limit} characters`);
	}
	return raw;
}

// The public interface writes the same words out. This does not compile when the two differ.
const CHANNELS: Record<Target, Omit<Choices[string], "enabled">> = {
	chat: {maintenance: false}, maintenance: {maintenance: true}, both: {maintenance: true, both: true},
} satisfies Record<NonNullable<EventDefaults["channel"]>, object>;

function defaultChoice(raw: unknown): Choices[string] | undefined {
	if (raw === undefined) { return; }
	if (!isRecord(raw)) { throw new DefinitionError("needs defaults as an object"); }
	const {enabled = false, channel = "chat"} = raw;
	if (typeof enabled !== "boolean") { throw new DefinitionError("needs defaults.enabled to be true or false"); }
	if (typeof channel !== "string" || !Object.hasOwn(CHANNELS, channel)) {
		throw new DefinitionError("needs defaults.channel to be chat, maintenance or both");
	}
	const choice = {enabled, ...CHANNELS[channel as Target]};
	return choice.enabled || choice.maintenance ? choice : undefined;
}

function define(name: string, definition: unknown, report: (problem: string) => void): PluginEvent {
	if (!isRecord(definition)) { throw new DefinitionError("must be an object"); }
	// Read each option once, so that it cannot change after the check. An unknown option here is a type error.
	const {subscribe, template, variables: calculated, label, description, example} =
		definition as Partial<Record<keyof EventDefinition<unknown>, unknown>>;
	if (typeof subscribe !== "function") { throw new DefinitionError("needs a subscribe function"); }
	const variables = readers(calculated, templateNames(template));
	const words = name.replaceAll("_", " ");
	let initial: Choices[string] | undefined;
	// A later version may add a channel. The event still works here, and starts off.
	try { initial = defaultChoice(definition.defaults); } catch (err) {
		report(`starts off because it ${err instanceof DefinitionError ? err.message : "has unreadable defaults"}`);
	}
	const event = {
		// Keep `this` for a definition that is an object with methods.
		subscribe: (send: Send<unknown>) => subscribe.call(definition, send) as unknown,
		template: template as string, variables,
		label: wording(label, words[0].toUpperCase() + words.slice(1), "label", LIMITS.label),
		description: wording(description, "", "description", LIMITS.description),
		initial,
	};
	const examples = example === undefined
		? Object.fromEntries(Object.keys(variables).map(key => [key, key.replaceAll("_", " ")]))
		: readVariables(event, example, key => {
			throw new DefinitionError(`cannot work out {${key}} from its example`);
		});
	// One row over the limit would make Clusterio refuse them all. A date can be longer on another day, so the
	// length cannot decide whether the event is accepted.
	return {...event, examples, sample: () => cut(exampleText(event, examples), MAX_EXAMPLE)};
}

/** Check one plugin's definition. A mistake in one event leaves its other events working. */
export function pluginEvents(raw: unknown, invalid: (problem: string) => void): Map<string, PluginEvent> {
	const events = new Map<string, PluginEvent>();
	if (!isRecord(raw) || (raw.events !== undefined && !isRecord(raw.events))) {
		invalid("chatRelay must be an object with events");
		return events;
	}
	const entries = Object.entries(raw.events ?? {});
	if (entries.length > LIMITS.events) {
		invalid(`chatRelay has more than ${LIMITS.events} events`);
		return events;
	}
	for (const [name, event] of entries) {
		if (!validName(name)) {
			invalid("an event name is reserved or not lower_snake_case");
			continue;
		}
		try { events.set(name, define(name, event, problem => invalid(`${name} ${problem}`))); } catch (err) {
			invalid(`${name} ${err instanceof DefinitionError ? err.message : "could not be read"}`);
		}
	}
	return events;
}

type SharedVariables = ReadonlyMap<string, (instance: Readonly<InstanceRecord>) => string>;

/** Facts about a server that every template can use. A mistake in one leaves the others working. */
export function pluginVariables(
	owner: string, raw: Partial<Record<keyof ChatRelay<object>, unknown>>, invalid: (problem: string) => void,
): SharedVariables {
	const variables = new Map<string, (instance: Readonly<InstanceRecord>) => string>();
	const {serverVariables} = raw;
	if (serverVariables === undefined) { return variables; }
	if (!isRecord(serverVariables)) { invalid("chatRelay.serverVariables must be an object"); return variables; }
	// `{plugin.name}` is a field of the event itself.
	if (owner === "plugin") { invalid("a plugin with this name cannot offer server variables"); return variables; }
	const entries = Object.entries(serverVariables);
	if (entries.length > LIMITS.shared) {
		invalid(`chatRelay offers more than ${LIMITS.shared} server variables`);
		return variables;
	}
	for (const [name, read] of entries) {
		if (!validName(name)) {
			invalid("a variable name is reserved or not lower_snake_case");
		} else if (typeof read === "function") {
			variables.set(name, instance => readVariables({variables: {[name]: read as (data: unknown) => unknown}},
				instance, () => invalid(`the variable ${name} has no usable value, so it was left blank`))[name]);
		} else {
			invalid(`the variable ${name} needs a function`);
		}
	}
	return variables;
}

export function eventMessage(
	event: Pick<PluginEvent, "template">, values: Record<string, string>, override?: string,
): EventMessage {
	return {template: event.template, override, values: pluginValues(values)};
}

function exampleText(event: Pick<PluginEvent, "template">, examples: Record<string, string>) {
	return MessageTemplate.renderEvent("{content}", eventMessage(event, examples), {
		instanceName: BASE_VARIABLES.get("instance_name")!.example,
		hostName: BASE_VARIABLES.get("host_name")!.example,
		instance: {version: "2.0.77", port: 34200, whitelist: true, modPack: "Vanilla Plus"},
		seconds: Math.floor(Date.now() / 1000),
	});
}
