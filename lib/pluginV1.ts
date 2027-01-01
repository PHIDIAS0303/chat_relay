import {Type, type Static} from "@sinclair/typebox";
import {Check as matches} from "@sinclair/typebox/value";
import {providerSpec, type ProviderData} from "./events/provider.js";
import type {EventSpec, RegisteredEvent} from "./events/registry.js";
import {emojiText, type EmojiLookup, type PrototypeRef} from "./items.js";
import {LIMITS, plain} from "./pluginDefinition.js";
import type {Emit, Icons, Offer, Offers, PluginMessage} from "./pluginEvents.js";
import {validName} from "./pluginSettings.js";
import {pluginText as escape, variableName, type PluginValue} from "./pluginTemplates.js";
import {decodeOverride} from "./templateMode.js";
import {variablesFor} from "./variables/context.js";
import {formatFrame, formatters} from "./variables/format.js";

/* Compatibility with `chatRelayV1`, the provider interface introduced in 2.2.0. */

const MAX_CONTENT = 512;
const textSchema = (maxLength: number) => Type.String({minLength: 1, maxLength});
const definition = Type.Object({
	name: textSchema(64), label: textSchema(64), description: textSchema(200), message: textSchema(200),
	sample: Type.Record(Type.String(), Type.Union([textSchema(100), Type.Integer()]), {maxProperties: 8}),
}, {additionalProperties: false});
type Definition = Static<typeof definition>;
type InlineIcon = PrototypeRef & {offset: number};
type Field = {raw: string, ref?: PrototypeRef};
type Custom = {override: string, template: string, fields: ReadonlyMap<string, Field>};
export type LegacyMessage = {
	text: string;
	icons: InlineIcon[];
	custom?: Custom;
};
export interface LegacyProvider {
	events: Definition[];
	subscribe: (emit: Emit) => () => void;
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

/** Undefined when the payload does not have exactly the fields and types of the sample. */
function readFields(event: Definition, payload: unknown, hints?: Icons): Custom["fields"] | undefined {
	if (!payload || typeof payload !== "object" || Array.isArray(payload)
		|| Object.keys(payload).length !== Object.keys(event.sample).length) { return; }
	const fields = new Map<string, Field>();
	for (const [key, example] of Object.entries(event.sample)) {
		if (!Object.hasOwn(payload, key)) { return; }
		const value = (payload as Record<string, unknown>)[key];
		if (typeof example === "string"
			? typeof value !== "string" || value.length > LIMITS.value || !plain(value)
			: !Number.isSafeInteger(value)) { return; }
		let ref: PrototypeRef | undefined;
		if (hints && typeof example === "string") {
			// A provider may compute its optional icon lazily. Keep the label if that fails.
			try { ref = reference(hints, key); } catch { ref = undefined; }
		}
		fields.set(key, {raw: String(value), ref});
	}
	return fields;
}

/** The v1 boundary retains text and icon offsets. Interpolate only validated fields, never provider markup. */
function render(
	spec: EventSpec<ProviderData>, fields: Custom["fields"], override?: string, handle?: RegisteredEvent<ProviderData>,
): PluginMessage | undefined {
	const data = deliveryValues({fields});
	const begin = handle?.begin ?? variablesFor(spec.variables);
	const ctx = begin({source: spec.example.source, data, seconds: 0, mode: handle ? "delivery" : "preview"});
	const icons: InlineIcon[] = [];
	const result = formatFrame(spec.template, ctx.bind({scope: "default"}), formatters(), (field, offset) => {
		if (field.kind === "pluginLabel" && field.value?.ref) { icons.push({...field.value.ref, offset}); }
	});
	if (!result || result.text.length > MAX_CONTENT) { return; }
	const {text} = result;
	if (override) { return {text, icons, custom: {override, template: decodeOverride(override).text, fields}}; }
	return icons.length ? {text, icons} : text;
}

/** Snapshot references before delivery. Only the destination formatter can turn them into emoji. */
export function deliveryValues({fields}: Pick<Custom, "fields">) {
	const values: Record<string, PluginValue> = {};
	for (const [name, {raw, ref}] of fields) { values[`plugin.${name}`] = {label: raw, ref}; }
	return values;
}

/** The provider supplies positions through named fields. Only a verified local lookup supplies markup. */
export function withIcons(message: LegacyMessage, lookup: EmojiLookup) {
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

function definitions(owner: string, raw: unknown, report: (problem: string) => void) {
	if (!Array.isArray(raw) || !raw.length || raw.length > 32) { throw new Error("Invalid event count"); }
	const events = new Map<string, Offer>();
	for (const input of raw) {
		// Copy first, so that it cannot change after the check.
		const event: unknown = structuredClone(input);
		if (!matches(definition, event)) { throw new Error("Invalid event definition"); }
		const {name, label, description, message} = event;
		const names = new Set(Array.from(message.matchAll(placeholder), match => match[1]));
		const fields = Object.keys(event.sample);
		const sampleFields = readFields(event, event.sample);
		const key = `${owner}.${name}`;
		const template = message.split(placeholder).map((part, i) => (
			i % 2 ? `{${variableName(part)}}` : escape(part)
		)).join("");
		const spec = providerSpec({owner, key, label, description, fields: event.sample}, template, "chatRelayV1");
		const sample = sampleFields && render(spec, sampleFields);
		if (!validName(name) || events.has(name) || ![label, description, message].every(plain)
			|| /[{}]/.test(message.replace(placeholder, "")) || fields.length !== names.size
			|| fields.some(id => !validName(id) || !names.has(id)) || !sample || typeof sample !== "string") {
			throw new Error("Invalid or duplicate event");
		}
		events.set(name, {
			spec,
			message: (data, override, icons, handle) => {
				const values = readFields(event, data, icons);
				if (!values) {
					report(`${name} was not posted, because its data needs the fields of its sample, each with a ` +
						`whole number or 1 to ${LIMITS.value} characters of plain text without slashes or links`);
					return;
				}
				const text = render(spec, values, override, handle);
				if (!text) {
					report(`${name} was not posted, because its own wording is over ${MAX_CONTENT} characters ` +
						"after Discord formatting is escaped");
				}
				return text;
			},
		});
	}
	return events;
}

/** The form since 2.2.0, `chatRelayV1`. Plugins with it keep working. */
export function readLegacyOffers(owner: string, provider: LegacyProvider, report: (problem: string) => void): Offers {
	return {
		events: definitions(owner, provider.events, report),
		variables: new Map(),
		start(emit) {
			const stop = provider.subscribe(emit);
			if (typeof stop === "function") { return stop; }
			// Reject asynchronous setup without leaving a rejected promise in the controller.
			void Promise.resolve(stop).catch(() => {});
			throw new Error("Expected a cleanup function");
		},
	};
}
