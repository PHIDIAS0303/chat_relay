import {
	addPluginConfigFields, Address, ControllerConfig, InstanceConfig, PermissionError,
	type InstanceStatus, type PluginNodeEnvInfo,
} from "@clusterio/lib";
import type {ControllerPluginContext} from "@clusterio/controller";
import {Check as matches} from "@sinclair/typebox/value";
import {vi} from "vitest";
import loadController from "../controller.js";
import {plugin} from "../index.js";
import type {IconPack} from "../lib/iconPack.js";
import {mockLogger} from "./logger.js";

addPluginConfigFields([plugin as PluginNodeEnvInfo]);

// Some tests freeze every timer before they start a controller.
const realImmediate = setImmediate;

type Handler = (...args: unknown[]) => unknown;
type Settings = Record<string, unknown>;

/** The real configs, so a renamed field or a rejected value fails here as it would in Clusterio. */
function configure<T extends ControllerConfig | InstanceConfig>(config: T, settings: Settings) {
	const fields: ControllerConfig = config as ControllerConfig;
	for (const [field, value] of Object.entries(settings)) { fields.set(field as never, value as never); }
	return config;
}

export const controllerConfig = (settings: Settings = {}) => (
	configure(new ControllerConfig("controller"), settings)
);
export const instanceConfig = (settings: Settings = {}) => configure(new InstanceConfig("controller"), settings);

function hook() {
	const handlers = new Map<string, Handler>();
	return {
		attach: vi.fn((name: string, handler: Handler) => { handlers.set(name, handler); }),
		detach: vi.fn((name: string) => { handlers.delete(name); }),
		async invoke(...args: unknown[]) {
			await Promise.all([...handlers.values()].map(handler => handler(...args)));
		},
	};
}

export function operator(id: string, permissions: Iterable<string> = []) {
	return {
		id, isDeleted: false, permissions: new Set(permissions),
		checkPermission(name: string) {
			if (!this.permissions.has(name)) { throw new PermissionError(`Permission denied: ${name}`); }
		},
	};
}

export interface InstanceSetup {
	id: number;
	status?: InstanceStatus;
	settings?: Settings;
}

export const fromControl = (id = 1) => new Address(Address.control, id);
export const fromInstance = (id: number) => new Address(Address.instance, id);

export interface ClusterSetup {
	settings?: Settings;
	instances?: InstanceSetup[];
	packs?: IconPack[];
	/** What the controller entrypoints of other plugins return, by name. */
	others?: Record<string, unknown>;
}

/** Load the controller plugin on a cluster in memory. Tests choose what the Discord bot answers. */
export async function startController({settings, instances = [], packs = [], others = {}}: ClusterSetup = {}) {
	const pluginInfos = Object.keys(others).map(name => ({name, controllerEntrypoint: "controller"}));
	addPluginConfigFields(pluginInfos as unknown as PluginNodeEnvInfo[]);
	const loadedPlugins = new Set<typeof pluginInfos[number]>();
	const records = instances.map(({id, status = "running", settings: own}) => ({
		id, status, config: instanceConfig({"instance.id": id, "instance.name": `Instance ${id}`, ...own}),
	}));
	const hooks = {
		modPacksUpdated: hook(), playerEvent: hook(), instanceConfigFieldChanged: hook(), instanceStatusChanged: hook(),
		hostConnectionEvent: hook(), shutdown: hook(),
	};
	const handlers = new Map<unknown, Handler>();
	const controller = {
		hooks, pluginInfos, loadedPlugins,
		config: controllerConfig(settings),
		instances: new Map(records.map(record => [record.id, record])),
		modPacks: new Map(packs.map(pack => [pack.id, pack])),
		hosts: new Map<number, {name: string}>(),
		users: new Map<string, ReturnType<typeof operator>>(),
		wsServer: {controlConnections: new Map<number, {user: {id: string}}>()},
		handle: vi.fn((type: unknown, handler: Handler) => { handlers.set(type, handler); }),
		sendTo: vi.fn(async (_dst: unknown, _message: unknown): Promise<unknown> => undefined),
	};
	const logger = mockLogger();
	await loadController({
		controller, plugin: {name: "chat_relay"}, logger,
		plugins: {
			checkEnabled: (name: string) => Object.hasOwn(others, name), waitFor: async (name: string) => others[name],
		},
	} as unknown as ControllerPluginContext);
	// Clusterio marks plugins as loaded only when all of them are.
	await new Promise(resolve => realImmediate(resolve));
	for (const info of pluginInfos) { loadedPlugins.add(info); }

	/** Deliver a message as the link does: validated, rebuilt from its JSON, and with a rejection for a throw. */
	async function call(message: object, src = fromControl()): Promise<any> {
		const {jsonSchema, fromJSON} = message.constructor as unknown as {
			jsonSchema?: Parameters<typeof matches>[0], fromJSON?: Handler,
		};
		const json = JSON.parse(JSON.stringify(message));
		if (jsonSchema && !matches(jsonSchema, json)) { throw new Error(`Invalid ${message.constructor.name}`); }
		return handlers.get(message.constructor)!(fromJSON ? fromJSON.call(message.constructor, json) : message, src);
	}

	return {controller, hooks, logger, call, records};
}

/** A mod pack as the cluster lists it. Only pack 42 has a catalog, see artwork(). */
export const modPack = (id = 42): IconPack => ({id, name: `Pack ${id}`, isDeleted: false, updatedAtMs: 1});
