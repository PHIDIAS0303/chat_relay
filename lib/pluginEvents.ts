import type {ControllerPluginContext, InstanceRecord} from "@clusterio/controller";
import {Type, type Static} from "@sinclair/typebox";
import {Check as matches} from "@sinclair/typebox/value";
import type {PluginNotice} from "../index.js";
import {TokenBuckets} from "./buckets.js";
import {escapeMarkup} from "./markup.js";
import {MAX_PLUGIN_NOTICES, validName} from "./pluginSettings.js";

const text = (maxLength: number) => Type.String({minLength: 1, maxLength});
const definition = Type.Object({
	name: text(64), label: text(64), description: text(200), message: text(200),
	sample: Type.Record(Type.String(), Type.Union([text(100), Type.Integer()]), {maxProperties: 8}),
}, {additionalProperties: false});
type Definition = Static<typeof definition>;
type Source = Readonly<InstanceRecord>;
type Emit = (instance: Source, name: string, payload: unknown) => Promise<void>;
interface Provider {
	events: Definition[];
	subscribe: (emit: Emit) => () => void;
}
type Deliver = (instance: Source, key: string, message: string, active: () => boolean) => Promise<void>;

// Notifications are short display text. Keep file paths, URLs and control characters out of examples and payloads.
function plain(value: string) {
	return value.length <= 200 && value.trim().length > 0
		&& !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\/]|\w+:\/|www\.|discord\.gg/iu.test(value);
}

const placeholder = /\{([a-z][a-z0-9_]*)\}/g;
function render(event: Definition, payload: unknown) {
	if (!payload || typeof payload !== "object" || Array.isArray(payload)
		|| Object.keys(payload).length !== Object.keys(event.sample).length) { return; }
	const fields = new Map<string, string>();
	for (const [key, example] of Object.entries(event.sample)) {
		if (!Object.hasOwn(payload, key)) { return; }
		const value = (payload as Record<string, unknown>)[key];
		if (typeof example === "string"
			? typeof value !== "string" || value.length > 100 || !plain(value)
			: !Number.isSafeInteger(value)) { return; }
		fields.set(key, String(value));
	}
	const result = event.message.replace(placeholder, (_, key: string) => fields.get(key)!);
	const escaped = escapeMarkup(result).replaceAll("@", "@\u200b");
	return escaped.length <= 512 ? escaped : undefined;
}

function definitions(owner: string, raw: unknown) {
	if (!Array.isArray(raw) || !raw.length || raw.length > 32) { throw new Error("Invalid event count"); }
	const events = new Map<string, {definition: Definition; preview: PluginNotice}>();
	for (const input of raw) {
		if (!matches(definition, input)) { throw new Error("Invalid event definition"); }
		const event = structuredClone(input);
		const {name, label, description, message} = event;
		const names = new Set(Array.from(message.matchAll(placeholder), match => match[1]));
		const fields = Object.keys(event.sample);
		const sample = render(event, event.sample);
		if (!validName(name) || events.has(name) || ![label, description, message].every(plain)
			|| /[{}]/.test(message.replace(placeholder, "")) || fields.length !== names.size
			|| fields.some(key => !validName(key) || !names.has(key)) || !sample) {
			throw new Error("Invalid or duplicate event");
		}
		events.set(name, {definition: event, preview: {owner, key: `${owner}.${name}`, label, description, sample}});
	}
	return events;
}

/** Controller-local API only. The loader identifies the provider, and the datastore identifies the source. */
export function discoverNotices(context: ControllerPluginContext, deliver: Deliver, signal: AbortSignal) {
	const {controller, plugins, logger} = context;
	const groups = new Map<string, {active: () => boolean; previews: PluginNotice[]}>();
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
			const stop = provider.subscribe(async (instance, name, payload) => {
				try {
					const event = events.get(name);
					const current = () => active() && controller.instances.get(instance.id) === instance
						&& instance.status === "running" && !instance.config.get("instance.is_template")
						&& (!info.instanceEntrypoint || instance.config.get(field) === true);
					if (!event || !instance || !current() || !limit.take(owner)) { return; }
					const message = render(event.definition, payload);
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
	return async () => {
		await ready;
		return [...groups.values()].filter(group => group.active()).flatMap(group => group.previews)
			.sort((a, b) => a.key.localeCompare(b.key));
	};
}
