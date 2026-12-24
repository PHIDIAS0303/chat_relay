import type {InstanceRecord} from "@clusterio/controller";
import {readOffers} from "./lib/pluginEvents.js";
import {INVALID_PLUGIN_NAME, validName} from "./lib/pluginSettings.js";

// What other plugins may import, during development only: the types of the contract and `connect` for their tests.
// `connect` reads a plugin with the relay's own code.
export type * from "./lib/pluginApi.js";

/** One time the plugin called `send`. */
export interface Call {
	event: string;
	/** What the plugin passed. Compare it with the server's own record, because the relay drops a copy. */
	instance: InstanceRecord;
	data: unknown;
}

/** The plugin's half of the contract. `calls` and `problems` grow while the plugin works. */
export interface Connection {
	/** The events that Chat Relay accepts. */
	events: string[];
	calls: Call[];
	/** What the plugin did wrong, in either phase. */
	problems: string[];
	/** Disconnect, as Chat Relay does when the controller stops. It also ends the plugin's subscriptions. */
	stop: () => Promise<void>;
}

/**
 * Connect a plugin as Chat Relay does when the controller starts. `name` is the plugin's own name and `plugin` is what
 * its controller entrypoint returns. Whether, where and how a message appears is Chat Relay's half, so it is not here.
 */
export function connect(name: string, plugin: unknown): Connection {
	const calls: Call[] = [];
	const problems: string[] = [];
	const report = (problem: string) => { if (!problems.includes(problem)) { problems.push(problem); } };
	const refused = (problem: string) => {
		report(problem);
		return {events: [], calls, problems, stop: async () => {}};
	};
	if (!validName(name)) { return refused(INVALID_PLUGIN_NAME); }
	let chatRelay: unknown;
	try { ({chatRelay} = (plugin ?? {}) as {chatRelay?: unknown}); } catch {
		return refused("chatRelay could not be read");
	}
	if (chatRelay === undefined) { return refused("there is no chatRelay to read"); }

	const offers = readOffers(name, chatRelay, report);
	const end = offers.start(async (instance, event, data) => {
		calls.push({event, instance, data});
		// Reading the values finds a field that is missing. The text itself is not the plugin's concern.
		offers.events.get(event)?.message(data);
	}) as () => Promise<unknown>;
	let ended: Promise<void> | undefined;
	const stop = () => (ended ??= end().then(() => {}, () => report("the plugin's cleanup failed")));
	return {events: [...offers.events.keys()], calls, problems, stop};
}
