import type {ControllerPluginContext, InstanceRecord} from "@clusterio/controller";
import {
	Command, CommandTree, type ControllerConfig, type InstanceConfig, type IUser, type PluginNodeEnvInfo,
} from "@clusterio/lib";
import type {Ctl, CtlPluginContext} from "@clusterio/ctl";
import type {InstancePluginContext} from "@clusterio/host";
import {Check as matches} from "@sinclair/typebox/value";
import type {BotLogger} from "../discord/index.js";
import {Relay, type Cluster, type RelayBot, type RelayConfig} from "../relay.js";

// Stand-ins for large objects, most of them Clusterio's. Each type names what the plugin reads, so the compiler still
// checks a fake against the real one. The cast in each function is for the rest, which a test never reaches.
// The two plugin contexts are looser: only the names are checked for the controller, and nothing for the instance.

type ReadConfig = {get(field: string): unknown};

/** A server as the controller lists it. The relay compares records by identity, so this returns the same object. */
export const instanceRecord = (fake: Partial<Pick<InstanceRecord, "id" | "status">> & {config?: ReadConfig}) => (
	fake as InstanceRecord
);

/** A running server for which every setting reads as off. */
export const runningInstance = () => instanceRecord({id: 1, status: "running", config: {get: () => false}});

/** Another installed plugin. */
export const pluginInfo = (fake: Pick<PluginNodeEnvInfo, "name" | "controllerEntrypoint" | "instanceEntrypoint">) => (
	fake as PluginNodeEnvInfo
);

interface ContextFake {
	controller: Partial<Record<keyof ControllerPluginContext["controller"], unknown>>;
	plugins?: Partial<Record<keyof ControllerPluginContext["plugins"], unknown>>;
	plugin?: Pick<PluginNodeEnvInfo, "name">;
	logger?: Partial<Pick<ControllerPluginContext["logger"], "verbose" | "info" | "warn" | "error">>;
}

export const controllerContext = (fake: ContextFake) => fake as ControllerPluginContext;

interface Answered<T> {
	name: string;
	Response: {jsonSchema: Parameters<typeof matches>[0], fromJSON: (json: never) => T};
}
/** An answer as it arrives. Clusterio's link refuses all of it when one value does not fit the schema. */
export function overLink<T>({name, Response}: Answered<T>, answer: unknown): T {
	const json: unknown = JSON.parse(JSON.stringify(answer));
	if (!matches(Response.jsonSchema, json)) { throw new Error(`Invalid answer to ${name}`); }
	return Response.fromJSON(json as never);
}

/** `instance` may name hooks and private parts that only some Clusterio versions have. */
export const instanceContext = (fake: Pick<ContextFake, "plugin" | "logger"> & {instance: object, host: object}) => (
	fake as InstancePluginContext
);

type AddCommands = CtlPluginContext["hooks"]["addCommands"];
export const ctlContext = (fake: {
	plugin: Pick<PluginNodeEnvInfo, "name">, hooks: {addCommands: Pick<AddCommands, "attach">},
}) => fake as CtlPluginContext;

/** The real relay for tests that only post plugin messages. It never connects, and knows no item names. */
export const postingRelay = (
	bot: Pick<RelayBot, "send">,
	cluster: Pick<Cluster, "instances" | "emoji"> & {config(): Partial<RelayConfig>},
	logger: BotLogger,
) => new Relay(bot as RelayBot, cluster as Cluster, logger);

/** A user of whom only the permission checks matter. */
export const checkedUser = (fake: Pick<IUser, "checkPermission">) => fake as IUser;

type Remote = "control" | "controller" | "host";
interface AnyField {
	set(field: string, value: unknown, remote?: Remote): void;
	stage(field: string, value: unknown, remote?: Remote): void;
}
/**
 * The same config for a name that is data, or for text from the dashboard or a command. Clusterio checks both when the
 * test runs and throws for a wrong one.
 */
export const anyField = (config: ControllerConfig | InstanceConfig) => config as AnyField;

/** What the commands use of clusterioctl. */
interface CtlFake {
	send(request: object): Promise<unknown>;
	output: {result(data: unknown, human?: () => void): void};
}

/** Run one command, such as `icons doctor`, with its parsed arguments. */
export async function runCommand(tree: CommandTree, path: string, args: Record<string, unknown>, ctl: CtlFake) {
	let node: Command | CommandTree | undefined = tree;
	for (const name of path.split(" ")) { node = node instanceof CommandTree ? node.get(name) : undefined; }
	if (!(node instanceof Command)) { throw new Error(`There is no command ${path}`); }
	await node.run(args, ctl as Ctl);
}
