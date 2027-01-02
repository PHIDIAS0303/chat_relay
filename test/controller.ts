import type {InstanceRecord} from "@clusterio/controller";
import {
	addPluginConfigFields, Address, ControllerConfig, InstanceConfig, PermissionError,
	type InstanceStatus, type PluginNodeEnvInfo,
} from "@clusterio/lib";
import {Check as matches} from "@sinclair/typebox/value";
import {vi} from "vitest";
import loadController from "../controller.js";
import {DiscordBot, type DiscordMessage} from "../discord/index.js";
import {plugin} from "../index.js";
import type {IconPack} from "../lib/iconPack.js";
import {PluginNoticesRequest} from "../lib/notices.js";
import {anyField, controllerContext, pluginInfo} from "./fakes.js";
import {mockLogger} from "./logger.js";
import {watchDeliveries} from "./deliveries.js";

addPluginConfigFields([plugin as PluginNodeEnvInfo]);

type Handler = (...args: unknown[]) => unknown;
type Settings = Record<string, unknown>;
/** What a request promises to answer. An event has no answer. */
type Answer<Message> = Message extends {constructor: {Response: {fromJSON(json: never): infer Result}}}
	? Result : undefined;

/** The real configs, so a renamed field or a rejected value fails here as it would in Clusterio. */
function configure<T extends ControllerConfig | InstanceConfig>(config: T, settings: Settings) {
	for (const [field, value] of Object.entries(settings)) { anyField(config).set(field, value); }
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
	/** The game that runs. */
	factorioVersion?: InstanceRecord["factorioVersion"];
	gamePort?: number;
	/** What the controller had saved, in place of `settings`. */
	config?: InstanceConfig;
}

type Game = Pick<InstanceSetup, "factorioVersion" | "gamePort">;

/** As in notifyStatus of Clusterio's host: the port always, and the real version only while the game runs. */
const reported = (status: InstanceStatus, config: InstanceConfig, {factorioVersion, gamePort}: Game) => ({
	status, gamePort: gamePort ?? config.get("factorio.game_port") ?? 34197,
	factorioVersion: status === "running" && factorioVersion || config.get("factorio.version"),
});

export const fromControl = (id = 1) => new Address(Address.control, id);
export const fromInstance = (id: number) => new Address(Address.instance, id);

export interface ClusterSetup {
	settings?: Settings;
	/** What the controller had saved, in place of `settings`. */
	config?: ControllerConfig;
	instances?: InstanceSetup[];
	packs?: IconPack[];
	/** What the controller entrypoints of other plugins return, by name. A promise is one that is still loading. */
	others?: Record<string, unknown>;
}

/** Load the controller plugin on a cluster in memory. Tests choose what the Discord bot answers. */
export async function startController({
	settings, config: saved, instances = [], packs = [], others = {},
}: ClusterSetup = {}) {
	const pluginInfos = Object.keys(others).map(name => pluginInfo({name, controllerEntrypoint: "controller"}));
	addPluginConfigFields(pluginInfos);
	// A config has only the fields that are known when it is made.
	const config = saved ?? controllerConfig(settings);
	const loadedPlugins = new Set<PluginNodeEnvInfo>();
	const records = instances.map(({id, status = "running", settings: own, config: kept, ...game}) => {
		const instance = kept ?? instanceConfig({"instance.id": id, "instance.name": `Instance ${id}`, ...own});
		return {id, config: instance, ...reported(status, instance, game)};
	});
	const hooks = {
		modPacksUpdated: hook(), playerEvent: hook(), instanceConfigFieldChanged: hook(), instanceStatusChanged: hook(),
		hostConnectionEvent: hook(), shutdown: hook(),
	};
	const handlers = new Map<unknown, Handler>();
	const controller = {
		hooks, pluginInfos, loadedPlugins,
		config,
		instances: Object.assign(new Map(records.map(record => [record.id, record])), {
			getForRequest(id: number) {
				const record = records.find(item => item.id === id);
				if (!record) { throw new Error("Instance not found"); }
				return record;
			},
			checkInheritance: vi.fn(),
			overrideField: vi.fn(),
		}),
		instanceConfigUpdated: vi.fn(async () => {}),
		modPacks: new Map(packs.map(pack => [pack.id, pack])),
		hosts: new Map<number, {name: string}>(),
		users: new Map<string, ReturnType<typeof operator>>(),
		wsServer: {controlConnections: new Map<number, {user: {id: string}}>()},
		handle: vi.fn((type: unknown, handler: Handler) => { handlers.set(type, handler); }),
		sendTo: vi.fn(async (_dst: unknown, _message: unknown): Promise<unknown> => undefined),
	};
	const logger = {...mockLogger(), audit: vi.fn()};
	const delivered = watchDeliveries();
	await loadController(controllerContext({
		controller, plugin: {name: "chat_relay"}, logger,
		plugins: {
			checkEnabled: (name: string) => Object.hasOwn(others, name), waitFor: async (name: string) => others[name],
		},
	}));
	// Clusterio marks plugins as loaded only when all of them are. By then the controller has read what they offer.
	const loading = Object.values(Object.getOwnPropertyDescriptors(others)).some(({value}) => value instanceof Promise);
	if (!loading) { await handlers.get(PluginNoticesRequest)!(); }
	for (const info of pluginInfos) { loadedPlugins.add(info); }

	/**
	 * Deliver a message as the link does: validated, rebuilt from its JSON, and with a rejection for a throw. The cast
	 * is for the handlers, which the map holds without the type of their answer.
	 */
	async function call<Message extends object>(message: Message, src = fromControl()) {
		const {jsonSchema, fromJSON} = message.constructor as {
			jsonSchema?: Parameters<typeof matches>[0], fromJSON?: Handler,
		};
		const json = JSON.parse(JSON.stringify(message));
		if (jsonSchema && !matches(jsonSchema, json)) { throw new Error(`Invalid ${message.constructor.name}`); }
		const received = fromJSON ? fromJSON.call(message.constructor, json) : message;
		return await handlers.get(message.constructor)!(received, src) as Answer<Message>;
	}

	/** Let the host report another status. Without a game it is one with the values that are set. */
	async function changeStatus(record: typeof records[number], status: InstanceStatus, game: Game = {}) {
		const previous = record.status;
		Object.assign(record, reported(status, record.config, game));
		await hooks.instanceStatusChanged.invoke(record, previous);
	}

	let stopped: Promise<void> | undefined;
	/** Shut the plugin down as Clusterio does. Only the first call does something. */
	const stop = () => (stopped ??= hooks.shutdown.invoke());

	return {controller, hooks, logger, call, records, changeStatus, delivered, stop};
}

/**
 * Hand the controller a line that somebody wrote in Discord. The controller makes its bot itself and the bot keeps the
 * callback private, so it is read by name.
 */
export async function writeInDiscord(bot: unknown, message: DiscordMessage) {
	if (!(bot instanceof DiscordBot)) { throw new Error("Expected the controller's bot"); }
	const receive: (line: DiscordMessage) => Promise<void> = Reflect.get(bot, "onMessage");
	await receive(message);
}

/** A mod pack as the cluster lists it. Only pack 42 has a catalog, see artwork(). */
export const modPack = (id = 42): IconPack => ({id, name: `Pack ${id}`, isDeleted: false, updatedAtMs: 1});
