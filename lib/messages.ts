import type * as lib from "@clusterio/lib";
import {DEFAULT_TEMPLATE, MAX_TEMPLATE_LENGTH} from "../index.js";
import {BASE_FIELDS, type InstanceDetails} from "./baseVariables.js";
import type {EventValues} from "./chatMessages.js";
import {
	EVENT_PLACEHOLDERS, requiredText, requiredVariables, TEMPLATES, type TemplateKind,
} from "./templates.js";
import {ownVariables} from "./pluginTemplates.js";
import {decodeOverride, encodeOverride} from "./templateMode.js";
import {chatParts} from "./events/chat.js";
import {TIMESTAMP_STYLES, escapeServerName} from "./markup.js";
import {oneLine} from "./oneLine.js";
import {catalog, descriptor} from "./events/catalog.js";
import {HOST_NOTICES, type HostEvent} from "./events/host.js";
import {INSTANCE_NOTICES} from "./events/instance.js";
import {namesSource, prepareBody, type BuiltinData} from "./events/builtin.js";
import {providerFields, type ProviderData} from "./events/provider.js";
import {accepts, type RegisteredEvent} from "./events/registry.js";
import type {EmojiLookup} from "./items.js";
import {formatFrame, formatters, sentence, type Fragment} from "./variables/format.js";
import {variablesFor} from "./variables/context.js";
import type {Formatters, RenderContext, RenderInput, Source} from "./variables/types.js";

export type {HostEvent} from "./events/host.js";

export {clockText, DATE_FORMATS, DEFAULT_TIMESTAMP_STYLE, type Clock} from "./variables/clocks.js";

/* The text of what is sent to Discord: chat lines through the template, and notices. */

export type {InstanceDetails} from "./baseVariables.js";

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

export function isPlaceholder(word: string): boolean {
	return WHOLE_PLACEHOLDER.test(word);
}

/**
 * Empty drafts reset to the default. Invalid stored values still have a safe rendering.
 * `kind` is for an event's own template. The shared template always needs `{content}`.
 */
export function validateTemplate(raw: unknown, kind?: TemplateKind) {
	const text = typeof raw === "string" ? normalizeTemplate(raw) : "";
	let problem: string | undefined;
	if (raw !== null && raw !== undefined && typeof raw !== "string") {
		problem = "The message template must be text.";
	} else if (text.length > MAX_TEMPLATE_LENGTH) {
		problem = `Templates are limited to ${MAX_TEMPLATE_LENGTH} characters.`;
	} else if (text && !(kind ? accepts(text, descriptor(kind).requirement, TEMPLATES[kind].placeholders)
		: text.includes("{content}"))) {
		const names = requiredVariables(kind);
		const suffix = names.length === 1 && names[0] === "content" ? " in the message template" : "";
		problem = names.length ? `Include ${requiredText(names)}${suffix}.` : "Choose a supported template variable.";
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
	readonly values: ProviderData;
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

interface Options {
	hostName?: string;
	instance?: InstanceDetails;
	values?: EventValues;
	mode?: RenderInput<unknown>["mode"];
}

interface Plan {
	shared: string;
	body?: string;
	wrapped?: boolean;
	kind?: TemplateKind;
	provider?: ProviderData;
	registration?: RegisteredEvent<ProviderData>;
}

const sharedContext = variablesFor<BuiltinData>({});

/** Default, override and layout bind separate content slots on one destination's context. */
function compose<D>(
	ctx: RenderContext<D>, plan: Plan, original: Fragment, plugin: boolean, table: Formatters,
) {
	const apply = (template: string, scope: "body" | "layout", content: Fragment) => formatFrame(
		plugin ? keepAdminLinks(template) : template, ctx.bind({scope, content}), table,
	);
	const body = plan.body ? apply(plan.body, "body", original) : undefined;
	const content = body && plugin ? sentence(body.text, true) : body;
	const result = body && !plan.wrapped ? body : apply(plan.shared, "layout", content ?? original)!;
	return plugin ? withoutLinks(result.text) : result.text;
}

export class MessageTemplate {
	private constructor(
		private readonly plan: Plan,
		private readonly options: Options,
		readonly isFallback = false,
		readonly problem?: string,
	) {}

	static parse(raw: unknown, options: Options & {playerChat?: unknown} = {}) {
		const {text, effective: shared, problem} = validateTemplate(raw);
		const own = validateTemplateOverride(options.playerChat, "CHAT");
		const plan: Plan = {shared};
		if (own.effective) {
			plan.kind = "CHAT";
			plan.body = own.text;
			plan.wrapped = own.wrapped;
		}
		return new MessageTemplate(plan, options, !text || Boolean(problem), problem);
	}

	static forEvent(kind: TemplateKind, shared: unknown, override: unknown, options: Options) {
		const layout = validateTemplate(shared);
		const own = validateTemplateOverride(override, kind);
		const body = own.effective && prepareBody(own.text, descriptor(kind).sourceNaming,
			own.wrapped ? layout.effective : undefined);
		return new MessageTemplate({kind, shared: layout.effective, body, wrapped: own.wrapped}, options,
			!body && (!layout.text || Boolean(layout.problem)), !body ? layout.problem : undefined);
	}

	static forPlugin(
		shared: unknown, override: string | null, options: Options & {
			values: ProviderData, registration?: RegisteredEvent<ProviderData>,
		},
	) {
		const {text, wrapped} = decodeOverride(override);
		const body = text && text.length <= MAX_TEMPLATE_LENGTH ? ownVariables(text, options.values) : undefined;
		const {values: provider, registration, ...source} = options;
		return new MessageTemplate({
			shared: validateTemplate(shared).effective, body, wrapped, provider, registration,
		}, source);
	}

	static renderEvent(
		shared: unknown, event: EventMessage, options: Options & {
			instanceName: string, seconds: number, registration?: RegisteredEvent<ProviderData>,
		},
	) {
		const model = MessageTemplate.forPlugin(shared, event.override ?? null, {...options, values: event.values});
		const template = options.registration?.descriptor.template ?? event.template;
		return model.renderPlugin(options.instanceName, "", options.seconds, undefined, template);
	}

	private input<D>(source: Source, seconds: number, data: RenderInput<D>["data"]): RenderInput<D> {
		return {source, seconds, data, mode: this.options.mode ?? "delivery"};
	}

	private source(instanceName: string): Source {
		const {hostName, instance} = this.options;
		return {
			kind: "instance", id: instance?.id ?? 0, instanceName, hostName,
			version: instance?.version, port: instance?.port, whitelist: instance?.whitelist,
			modPack: instance?.modPack,
		};
	}

	private providerContext(name: string, seconds: number) {
		const {provider = {}, registration} = this.plan;
		const {instance} = this.options;
		const begin = registration?.begin ?? variablesFor(providerFields(provider));
		const input = this.input<ProviderData>(this.source(name), seconds, provider);
		return begin(input, instance?.shared, instance?.examples);
	}

	renderPlugin(name: string, content: string, seconds: number, lookup?: EmojiLookup, template?: string) {
		const ctx = this.providerContext(name, seconds);
		const table = formatters(lookup);
		const original = template === undefined ? content
			: formatFrame(template, ctx.bind({scope: "default"}), table)!.text;
		return compose(ctx, this.plan, sentence(original, true), true, table);
	}

	/** Annotate substitutions in a preview copy, after validation and before interpolation. */
	markPreview(key: string, marker: string) {
		const mark = (text: string) => text.replace(RENDER_PART, (part, name, clock) => {
			const field = name ?? (clock === "utc" ? "utctime" : clock) ?? "content";
			return field === key ? marker + part + marker : part;
		});
		const {body, shared} = this.plan;
		return new MessageTemplate({
			...this.plan, body: body && mark(body), shared: body && key === "content" ? shared : mark(shared),
		}, this.options, this.isFallback, this.problem);
	}

	/** Split only after item and GPS processing. Missing senders retain the full shared line. */
	renderChat(name: string, line: string, seconds: number) {
		const parts = chatParts(line, this.plan.body);
		return this.builtin(this.source(name), parts?.content ?? line, seconds, parts?.values ?? {},
			parts ? this.plan : {...this.plan, body: undefined});
	}

	render(name: string, content: string, seconds: number): string {
		if (this.plan.provider) {
			return compose(this.providerContext(name, seconds), this.plan, sentence(content), false, formatters());
		}
		const plan = this.plan.kind && descriptor(this.plan.kind).binding.type === "chat"
			? {...this.plan, body: undefined} : this.plan;
		return this.builtin(this.source(name), content, seconds, this.options.values ?? {}, plan);
	}

	private builtin(source: Source, content: string, seconds: number, values: BuiltinData, plan: Plan) {
		const instance = source.kind === "instance" ? this.options.instance : undefined;
		const event = plan.kind && (instance?.catalog ?? catalog).events[plan.kind];
		const input = this.input<BuiltinData>(source, seconds, {...values, sentence: content});
		const ctx = (event?.begin ?? sharedContext)(input, instance?.shared, instance?.examples);
		const table = formatters();
		const original = event && (event.spec.original?.(ctx)
			?? formatFrame(event.spec.template, ctx.bind({scope: "default"}), table));
		return compose(ctx, plan, original ?? sentence(content), false, table);
	}

	statusNotice(kind: TemplateKind, name: string, status: string, seconds: number) {
		const rule = descriptor(kind).sourceNaming!;
		const {shared, body, wrapped} = this.plan;
		const named = namesSource(rule, body) || ((!body || wrapped) && namesSource(rule, shared));
		const label = rule.label.split(" ")[0];
		const source = descriptor(kind).sourceKind === "host"
			? {kind: "host" as const, hostName: name} : this.source(name);
		const shown = named ? label : `${label} ${escapeServerName(oneLine(name))}`;
		return this.builtin(source, `**${shown} ${status}**`, seconds, {status}, {...this.plan, kind});
	}

	instanceNotice(
		name: string, previous: lib.InstanceStatus | undefined, current: lib.InstanceStatus, seconds: number,
	): string | null {
		const status = previous && INSTANCE_NOTICES[`${previous}:${current}`];
		return status ? this.statusNotice("INSTANCE", name, status, seconds) : null;
	}

	hostNotice(name: string, event: HostEvent, seconds: number): string | null {
		const status = HOST_NOTICES[event];
		return status ? this.statusNotice("HOST", name, status, seconds) : null;
	}
}
