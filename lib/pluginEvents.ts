import {createCatalog} from "./events/catalog.js";
import {providerInitial, providerRow, providerSpec, type ProviderData, type ProviderSpec} from "./events/provider.js";
import type {RegisteredEvent} from "./events/registry.js";
import type {ControllerPluginContext, InstanceRecord} from "@clusterio/controller";
import {MAX_TEMPLATE_LENGTH, type PluginNotice, type SharedVariable} from "./notices.js";
import {TokenBuckets} from "./buckets.js";
import type {PrototypeRef} from "./items.js";
import {fitsEvent, type PluginTemplates} from "./pluginTemplates.js";
import type {ChatRelay} from "./pluginApi.js";
import {initialChoices, INVALID_PLUGIN_NAME, MAX_PLUGIN_NOTICES, validName} from "./pluginSettings.js";
import {
	eventMessage, LIMITS, pluginEvents, pluginVariables, readVariables, type PluginEvent,
} from "./pluginDefinition.js";
import {readLegacyOffers, type LegacyMessage, type LegacyProvider} from "./pluginV1.js";
import type {EventMessage} from "./messages.js";

export type Source = Readonly<InstanceRecord>;
export type {PrototypeRef} from "./items.js";
export type Icons = Readonly<Record<string, PrototypeRef>>;
export type Emit = (instance: Source, name: string, payload: unknown, icons?: Icons) => Promise<void>;
export type PluginMessage = string | EventMessage | LegacyMessage;
/** One event, whichever form its plugin offers it in. */
export interface Offer {
	spec: ProviderSpec;
	message: (data: unknown, override?: string, icons?: Icons,
		handle?: RegisteredEvent<ProviderData>) => PluginMessage | undefined;
}
export interface Offers {
	events: ReadonlyMap<string, Offer>;
	variables: ReturnType<typeof pluginVariables>;
	/** Start listening. A returned function stops it. */
	start: (emit: Emit) => unknown;
}
type Deliver = (instance: Source, key: string, message: PluginMessage, active: () => boolean) => Promise<void>;

/** A copy or a stale record looks right here. The relay compares it with the cluster's own record later. */
function isServer(value: unknown) {
	try {
		const {id, config} = value as Source;
		return typeof id === "number" && typeof config.get === "function";
	} catch { return false; }
}

/** The current form, `chatRelay`. The contract kit for other plugins reads it with this too. */
export function readOffers(owner: string, raw: unknown, report: (problem: string) => void): Offers {
	let events: ReturnType<typeof pluginEvents> = new Map();
	let variables: Offers["variables"] = new Map();
	try {
		events = pluginEvents(raw, report);
		if (raw && typeof raw === "object" && !Array.isArray(raw)) {
			variables = pluginVariables(owner, raw, report);
			const {events: named, serverVariables} = raw as ChatRelay<object>;
			if ("variables" in raw) {
				report("chatRelay.variables is not used. Server variables belong in chatRelay.serverVariables");
			}
			// A misspelled `events` would otherwise look like a plugin that has nothing to say.
			if (named === undefined && serverVariables === undefined) {
				report("chatRelay offers no events or server variables");
			}
		}
	} catch { report("chatRelay could not be read"); }
	const offer = (name: string, event: PluginEvent): Offer => ({
		spec: providerSpec({
			owner, key: `${owner}.${name}`, label: event.label, description: event.description,
			fields: event.examples, initial: event.initial,
		}, event.template),
		message: (data, override) => eventMessage(event, readVariables(event, data, variable => (
			report(`${name} has no usable value for {${variable}}, so it was left blank`)
		)), override),
	});
	return {
		events: new Map([...events].map(([name, event]) => [name, offer(name, event)])),
		variables,
		start(emit) {
			const stops: unknown[] = [];
			const state: {phase: "register" | "execute" | "stopped"} = {phase: "register"};
			for (const [name, {subscribe}] of events) {
				const failed = () => report(`subscribing to ${name} failed`);
				try {
					const stop = subscribe((instance, data) => {
						if (state.phase === "stopped") { return; }
						if (state.phase === "register") {
							report(`${name} was sent inside subscribe, before anything can be posted`);
						} else if (isServer(instance)) {
							void emit(instance, name, data);
						} else {
							report(`${name} was sent without the server's record from controller.instances`);
						}
					});
					if (typeof stop === "function") { stops.push(stop); }
					if (stop && typeof (stop as {then?: unknown}).then === "function") {
						// Its cleanup arrives too late to be used, and what it sends early is lost.
						report(`${name} has an async subscribe function`);
						Promise.resolve(stop).catch(() => {});
					}
				} catch { failed(); }
			}
			state.phase = "execute";
			return async () => {
				state.phase = "stopped";
				// One that fails must not hide that another is still busy.
				const ended = await Promise.allSettled(stops.map(async stop => (stop as () => unknown)()));
				if (ended.some(({status}) => status === "rejected")) { throw new Error("A cleanup failed"); }
			};
		},
	};
}

/** Controller-local API only. The loader identifies the provider, and the datastore identifies the source. */
export function discoverNotices(
	context: ControllerPluginContext, deliver: Deliver, signal: AbortSignal,
	getTemplates: () => PluginTemplates = () => ({}), isOn: (key: string) => boolean = () => true,
) {
	const {controller, plugins, logger} = context;
	const catalog = createCatalog();
	const groups = new Map<string, {
		active: () => boolean;
		/** Active, or about to be. Clusterio marks plugins as loaded only when all of them are. */
		offering: () => boolean;
		events: Offer[];
		variables: Offers["variables"];
	}>();
	const limit = new TokenBuckets(LIMITS.burst, LIMITS.perSecond, owner => {
		logger.warn(`[Chat Relay] ${owner}: it sends events too fast, so some are not posted. ` +
			`It can send ${LIMITS.burst} at once, then ${LIMITS.perSecond} per second.`);
	});
	const reported = new Set<string>();
	// A busy event can repeat the same mistake. Its author needs to read it once.
	const report = (owner: string, problem: string) => {
		const text = `[Chat Relay] ${owner}: ${problem}.`;
		if (!reported.has(text)) { reported.add(text); logger.warn(text); }
	};
	const owners = (controller.pluginInfos ?? []).filter(info => (
		info.controllerEntrypoint && info.name !== "chat_relay" && plugins.checkEnabled(info.name)
	));
	let total = 0;
	// Do not hold up plugin loading or create a dependency cycle with a waiting provider.
	const ready = Promise.all(owners.map(async info => {
		const owner = info.name;
		// The error itself is not logged, because the other plugin wrote it. This says what we were doing.
		let failure = "chatRelay could not be read";
		try {
			// Clusterio logs a plugin that did not load, and gives nothing here.
			const api = await plugins.waitFor<{chatRelay?: unknown, chatRelayV1?: LegacyProvider} | undefined>(owner);
			if (signal.aborted) { return; }
			// A plugin can offer both, so that an older Chat Relay still finds the first form.
			const offered = api?.chatRelay;
			if (!validName(owner)) {
				if (offered !== undefined || api?.chatRelayV1) { report(owner, INVALID_PLUGIN_NAME); }
				return;
			}
			let offers = offered === undefined ? undefined
				: readOffers(owner, offered, problem => report(owner, problem));
			if (!offers?.events.size) {
				failure = "chatRelayV1 cannot be used";
				const legacy = api?.chatRelayV1;
				if (legacy) {
					offers = {
						...readLegacyOffers(owner, legacy, problem => report(owner, problem)),
						...offers && {variables: offers.variables},
					};
				}
			}
			if (!offers || !(offers.events.size || offers.variables.size)) { return; }
			const {events, variables, start} = offers;
			if (groups.has(owner)) { report(owner, "another plugin has the same name"); return; }
			if (events.size + total > MAX_PLUGIN_NOTICES) {
				report(owner, `there is no room for its events, because all plugins share ${MAX_PLUGIN_NOTICES}`);
				return;
			}
			const field = `${owner}.load_plugin` as const;
			const offering = () => !signal.aborted && groups.has(owner) && controller.config.get(field) === true;
			const active = () => offering() && controller.loadedPlugins.has(info);
			const stop = start(async (instance, name, payload, icons) => {
				const event = events.get(name);
				// The first form passes any name. Never log one that the plugin did not offer.
				if (!event) { return; }
				try {
					const own = instance && controller.instances.get(instance.id);
					if (own && own !== instance && active()) {
						report(owner, `${name} was sent with a copy of the server's record from controller.instances`);
					}
					const current = () => active() && controller.instances.get(instance.id) === instance
						&& instance.status === "running" && !instance.config.get("instance.is_template")
						&& (!info.instanceEntrypoint || instance.config.get(field) === true);
					const key = event.spec.id;
					if (!instance || !current() || !isOn(key) || !limit.take(owner)) { return; }
					const saved = getTemplates()[key];
					const message = event.message(
						payload, saved && fitsEvent(saved, event.spec.binding.schema) ? saved.override : undefined,
						icons, catalog.providers.get(key),
					);
					if (message) { await deliver(instance, key, message, current); }
				} catch { report(owner, `a message of ${name} could not be prepared or sent`); }
			});
			const dispose: (() => void)[] = [];
			try {
				for (const event of events.values()) {
					failure = `could not register event ${event.spec.id}`;
					const handle = catalog.registry.register(event.spec);
					catalog.providers.set(event.spec.id, handle);
					dispose.push(() => {
						catalog.providers.delete(event.spec.id);
						handle.dispose();
					});
				}
				failure = "could not register server variables";
				dispose.push(catalog.registry.registerServerVariables(owner, Object.fromEntries(
					[...variables].map(([name, read]) => [name, {
						kind: "pluginLabel", description: name, example: name.replaceAll("_", " "), missing: "blank",
						read: ({source}) => {
							if (!active() || source.kind !== "instance") { return undefined; }
							const instance = controller.instances.get(source.id);
							return instance ? {label: read(instance)} : undefined;
						},
					}]),
				)));
			} catch (error) {
				for (const remove of dispose) { remove(); }
				await Promise.resolve((stop as () => unknown)()).catch(() => {});
				throw error;
			}
			total += events.size;
			groups.set(owner, {active, offering, events: [...events.values()], variables});
			signal.addEventListener("abort", () => {
				for (const remove of dispose) { remove(); }
				const failed = () => report(owner, "its cleanup failed");
				try { void Promise.resolve((stop as () => unknown)()).catch(failed); } catch { failed(); }
			}, {once: true});
		} catch { report(owner, failure); }
	}));
	const templates = async (sources = false) => {
		await ready;
		return [...groups.values()].filter(group => group.active())
			.flatMap(group => group.events.map(event => {
				const descriptor = catalog.providers.get(event.spec.id)!.descriptor;
				const row = providerRow(descriptor);
				if (!sources) { return row; }
				const template = descriptor.template.length <= MAX_TEMPLATE_LENGTH ? descriptor.template : "{content}";
				return {...row, template};
			}))
			.sort((a, b) => a.key.localeCompare(b.key));
	};
	// The response of 2.2.0 is closed, so its rows have only what a dashboard of that version knows.
	const list = async (): Promise<PluginNotice[]> => (await templates()).map((
		{fields: _fields, initial: _initial, ...notice},
	) => notice);
	const offers = async (sources = false) => {
		const events = await templates(sources);
		const variables: SharedVariable[] = [...groups].filter(([, group]) => group.active())
			.flatMap(([owner, group]) => [...group.variables.keys()].map(name => (
				{name: `${owner}.${name}`, example: name.replaceAll("_", " ")}
			))).sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_PLUGIN_NOTICES);
		return {events, variables};
	};
	/** What the authors chose, for events that no admin has decided about. */
	const defaults = () => initialChoices([...groups.values()].filter(group => group.offering())
		.flatMap(group => group.events.map(({spec}) => ({key: spec.id, initial: providerInitial(spec.binding)}))));
	return Object.assign(list, {ready, templates, offers, defaults, catalog});
}
