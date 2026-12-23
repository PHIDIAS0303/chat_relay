import type {ControllerPluginContext, InstanceRecord} from "@clusterio/controller";
import {Type, type Static} from "@sinclair/typebox";
import {Check as matches} from "@sinclair/typebox/value";
import {decodeOverride} from "./templateMode.js";
import type {PluginNotice, PluginTemplateNotice} from "./notices.js";
import {TokenBuckets} from "./buckets.js";
import {emojiText, type EmojiLookup} from "./items.js";
import {pluginSchema, pluginText as escape, type PluginTemplates, type PluginValue} from "./pluginTemplates.js";
import {MAX_PLUGIN_NOTICES, validName} from "./pluginSettings.js";

const MAX_CONTENT = 512;
const textSchema = (maxLength: number) => Type.String({minLength: 1, maxLength});
const definition = Type.Object({
	name: textSchema(64), label: textSchema(64), description: textSchema(200), message: textSchema(200),
	sample: Type.Record(Type.String(), Type.Union([textSchema(100), Type.Integer()]), {maxProperties: 8}),
}, {additionalProperties: false});
type Definition = Static<typeof definition>;
type Source = Readonly<InstanceRecord>;
/** Optional hints for the v1 emitter. Only the relay chooses the pack, bot and destination. */
export interface PrototypeRef {
	readonly category: "item" | "quality";
	readonly id: string;
}
type Icons = Readonly<Record<string, PrototypeRef>>;
export type Emit = (instance: Source, name: string, payload: unknown, icons?: Icons) => Promise<void>;
type InlineIcon = PrototypeRef & {offset: number};
type Field = {label: string, raw: string, ref?: PrototypeRef};
type Custom = {override: string, template: string, fields: ReadonlyMap<string, Field>};
export type PluginMessage = string | {
	text: string;
	icons: InlineIcon[];
	custom?: Custom;
};
interface Provider {
	events: Definition[];
	subscribe: (emit: Emit) => () => void;
}
type Deliver = (instance: Source, key: string, message: PluginMessage, active: () => boolean) => Promise<void>;

// Notifications are short display text. Keep file paths, URLs and control characters out of examples and payloads.
function plain(value: string) {
	return value.length <= 200 && value.trim().length > 0
		&& !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\/]|\w+:\/|www\.|discord\.gg/iu.test(value);
}

const placeholder = /\{([a-z][a-z0-9_]*)\}/g;
function reference(icons: Icons, field: string): PrototypeRef | undefined {
	if (typeof icons !== "object" || Array.isArray(icons) || !Object.hasOwn(icons, field)) { return; }
	const ref = icons[field];
	if (!ref || typeof ref !== "object" || Array.isArray(ref) || !Object.hasOwn(ref, "category")
		|| !Object.hasOwn(ref, "id") || Object.keys(ref).length !== 2) { return; }
	const {category, id} = ref;
	if ((category !== "item" && category !== "quality") || typeof id !== "string"
		|| !/^[\w-][\w.-]{0,127}$/.test(id) || id.includes("..")) { return; }
	return {category, id};
}

function render(event: Definition, payload: unknown, hints?: Icons, override?: string): PluginMessage | undefined {
	if (!payload || typeof payload !== "object" || Array.isArray(payload)
		|| Object.keys(payload).length !== Object.keys(event.sample).length) { return; }
	const fields = new Map<string, Field>();
	for (const [key, example] of Object.entries(event.sample)) {
		if (!Object.hasOwn(payload, key)) { return; }
		const value = (payload as Record<string, unknown>)[key];
		if (typeof example === "string"
			? typeof value !== "string" || value.length > 100 || !plain(value)
			: !Number.isSafeInteger(value)) { return; }
		let ref: PrototypeRef | undefined;
		if (hints && typeof example === "string") {
			// A provider may compute its optional icon lazily. Keep the label if that fails.
			try { ref = reference(hints, key); } catch { ref = undefined; }
		}
		fields.set(key, {label: escape(String(value)), raw: String(value), ref});
	}
	// Keep positions in escaped text. A literal label or provider-supplied tag cannot claim a slot.
	const icons: InlineIcon[] = [];
	let text = "";
	let end = 0;
	for (const match of event.message.matchAll(placeholder)) {
		const {label, ref} = fields.get(match[1])!;
		text += escape(event.message.slice(end, match.index));
		if (ref) { icons.push({...ref, offset: text.length}); }
		text += label;
		end = match.index + match[0].length;
	}
	text += escape(event.message.slice(end));
	if (text.length > MAX_CONTENT) { return; }
	if (override) { return {text, icons, custom: {override, template: decodeOverride(override).text, fields}}; }
	return icons.length ? {text, icons} : text;
}

/** Reuse the validated snapshots. A provider's hints can change after emit returns. */
export function deliveryValues({fields, template}: Custom, lookup?: EmojiLookup) {
	const values: Record<string, PluginValue> = {};
	for (const [name, {raw, ref}] of fields) {
		if (!template.includes(`{plugin.${name}}`)) { continue; }
		let icon: string | undefined;
		if (ref && lookup) {
			try { icon = emojiText(lookup(ref.category, ref.id)); } catch { /* Keep the label. */ }
		}
		values[`plugin.${name}`] = {label: raw, icon};
	}
	return values;
}

/** The provider supplies positions through named fields. Only a verified local lookup supplies markup. */
export function withIcons(message: Exclude<PluginMessage, string>, lookup: EmojiLookup) {
	const {text, icons} = message;
	let content = "";
	let start = 0;
	for (const {category, id, offset} of icons) {
		content += text.slice(start, offset);
		start = offset;
		try {
			const emoji = emojiText(lookup(category, id));
			if (emoji) { content += `${emoji} `; }
		} catch { return text; }
	}
	content += text.slice(start);
	return content.length <= MAX_CONTENT ? content : text;
}

function definitions(owner: string, raw: unknown) {
	if (!Array.isArray(raw) || !raw.length || raw.length > 32) { throw new Error("Invalid event count"); }
	const events = new Map<string, {definition: Definition; preview: PluginTemplateNotice; schema: string}>();
	for (const input of raw) {
		if (!matches(definition, input)) { throw new Error("Invalid event definition"); }
		const event = structuredClone(input);
		const {name, label, description, message} = event;
		const names = new Set(Array.from(message.matchAll(placeholder), match => match[1]));
		const fields = Object.keys(event.sample);
		const sample = render(event, event.sample);
		if (!validName(name) || events.has(name) || ![label, description, message].every(plain)
			|| /[{}]/.test(message.replace(placeholder, "")) || fields.length !== names.size
			|| fields.some(key => !validName(key) || !names.has(key)) || !sample || typeof sample !== "string") {
			throw new Error("Invalid or duplicate event");
		}
		events.set(name, {
			definition: event, schema: pluginSchema(event.sample),
			preview: {owner, key: `${owner}.${name}`, label, description, sample, fields: event.sample},
		});
	}
	return events;
}

/** Controller-local API only. The loader identifies the provider, and the datastore identifies the source. */
export function discoverNotices(
	context: ControllerPluginContext, deliver: Deliver, signal: AbortSignal,
	getTemplates: () => PluginTemplates = () => ({}),
) {
	const {controller, plugins, logger} = context;
	const groups = new Map<string, {active: () => boolean; previews: PluginTemplateNotice[]}>();
	const limit = new TokenBuckets(5, 1, () => {});
	const warn = (owner: string) => logger.warn(`[Chat Relay] Cannot use notifications from ${owner}.`);
	const owners = (controller.pluginInfos ?? []).filter(info => (
		info.controllerEntrypoint && validName(info.name) && plugins.checkEnabled(info.name)
	));
	let total = 0;
	// Do not hold up plugin loading or create a dependency cycle with a waiting provider.
	const ready = Promise.all(owners.map(async info => {
		const owner = info.name;
		try {
			const api = await plugins.waitFor<{chatRelayV1?: Provider}>(owner);
			const provider = api?.chatRelayV1;
			if (!provider || signal.aborted) { return; }
			const events = definitions(owner, provider.events);
			if (groups.has(owner) || events.size + total > MAX_PLUGIN_NOTICES) {
				throw new Error("Invalid provider or capacity");
			}
			const field = `${owner}.load_plugin` as const;
			const active = () => !signal.aborted && groups.has(owner) && controller.loadedPlugins.has(info)
				&& controller.config.get(field) === true;
			const stop = provider.subscribe(async (instance, name, payload, icons) => {
				try {
					const event = events.get(name);
					const current = () => active() && controller.instances.get(instance.id) === instance
						&& instance.status === "running" && !instance.config.get("instance.is_template")
						&& (!info.instanceEntrypoint || instance.config.get(field) === true);
					if (!event || !instance || !current() || !limit.take(owner)) { return; }
					const saved = getTemplates()[event.preview.key];
					const message = render(event.definition, payload, icons,
						saved?.schema === event.schema ? saved.override : undefined);
					if (message) { await deliver(instance, event.preview.key, message, current); }
				} catch { warn(owner); }
			});
			if (typeof stop !== "function") {
				// Reject asynchronous setup without leaving a rejected promise in the controller.
				void Promise.resolve(stop).catch(() => {});
				throw new Error("Expected a cleanup function");
			}
			total += events.size;
			groups.set(owner, {active, previews: [...events.values()].map(item => item.preview)});
			signal.addEventListener("abort", () => {
				try { void Promise.resolve(stop()).catch(() => warn(owner)); } catch { warn(owner); }
			}, {once: true});
		} catch { warn(owner); }
	}));
	const templates = async () => {
		await ready;
		return [...groups.values()].filter(group => group.active()).flatMap(group => group.previews)
			.sort((a, b) => a.key.localeCompare(b.key));
	};
	const list = async (): Promise<PluginNotice[]> => (await templates()).map(({fields: _fields, ...notice}) => notice);
	return Object.assign(list, {templates});
}
