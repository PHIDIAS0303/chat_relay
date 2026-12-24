import {vi} from "vitest";
import {DiscordBot} from "../discord/index.js";
import {startController, type ClusterSetup} from "./controller.js";

export const CHAT = "111111111111111111";
export const OTHER = "222222222222222222";

interface DemoSetup extends Pick<ClusterSetup, "settings" | "instances"> {
	/** Beside the `subscribe` function of its one event, `demo.found`. */
	event?: object;
	/** Beside `events`. */
	offer?: object;
}

/** The real controller with one other plugin, named demo. Only Discord is replaced, by one that accepts every line. */
export async function startWithDemo({settings, instances = [{id: 1}], event, offer}: DemoSetup = {}) {
	const place = {guildId: "333333333333333333", guildName: "Factory", guildIcon: null, channelName: "chat"};
	const {prototype} = DiscordBot;
	vi.spyOn(prototype, "connect").mockResolvedValue(true);
	vi.spyOn(prototype, "listen").mockResolvedValue(true);
	vi.spyOn(prototype, "inspector").mockReturnValue(async () => ({label: "#chat", problems: [], place}));
	const post = vi.spyOn(prototype, "send").mockResolvedValue({sent: 1});

	let send: ((instance: unknown) => void) | undefined;
	const subscribe = (given: typeof send) => { send = given; };
	const cluster = await startController({
		settings: {"chat_relay.default_channel_id": CHAT, "chat_relay.message_template": "{content}", ...settings},
		instances,
		others: {demo: {chatRelay: {events: {found: {subscribe, template: "Found it", ...event}}, ...offer}}},
	});
	const posts = () => post.mock.calls.map(([channel, text]) => ({channel, text}));
	return {
		...cluster, posts,
		/** Let the plugin send its event from the first instance. Returns what is posted for it. */
		async found() {
			post.mockClear();
			send?.(cluster.records[0]);
			await new Promise(resolve => setImmediate(resolve));
			return posts();
		},
	};
}
