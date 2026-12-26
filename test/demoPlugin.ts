import type {ClusterSetup} from "./controller.js";
import {it as base} from "./controllerFixtures.js";
import {settled} from "./settled.js";

interface DemoSetup extends Pick<ClusterSetup, "settings" | "instances"> {
	/** Beside the `subscribe` function of its one event, `demo.found`. */
	event?: object;
	/** Beside `events`. */
	offer?: object;
}

/** Another plugin, named demo. `send` sends its event from a server. */
export function demoPlugin(event: object = {}, offer: object = {}) {
	let given: ((instance: unknown, data?: unknown) => void) | undefined;
	const subscribe = (send: typeof given) => { given = send; };
	return {
		others: {demo: {chatRelay: {events: {found: {subscribe, template: "Found it", ...event}}, ...offer}}},
		send: (instance: unknown, data?: unknown) => given?.(instance, data),
	};
}

export const it = base
	/** Starts the real controller with the plugin. `found` lets it send its event, and returns what Discord shows. */
	.extend("startWithDemo", ({start, discord}) => async ({settings, instances, event, offer}: DemoSetup = {}) => {
		const demo = demoPlugin(event, offer);
		const cluster = await start(settings, {others: demo.others, ...instances && {instances}});
		return {
			...cluster,
			async found() {
				const before = discord.messages.length;
				demo.send(cluster.records[0]);
				await settled();
				return discord.messages.slice(before);
			},
		};
	});
