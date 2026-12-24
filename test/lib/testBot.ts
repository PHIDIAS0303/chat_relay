import {vi} from "vitest";
import {parseChannelSetting} from "../../lib/channels.js";

/** A bot for test notifications. It finds every channel on one server and sends every message. */
export const testBot = (guildId: string) => ({
	checkChannel: vi.fn(async () => ({
		verdict: "ok" as const, brief: null, label: null, problems: [],
		place: {guildId, guildIcon: null, guildName: "Demo", channelName: "test"},
	})),
	send: vi.fn(async (_channel: string, _message: string) => ({sent: 1})),
});

/** The saved route of an event that goes to one chat channel. */
export function chatRoute(channel: string, server: string) {
	const chat = parseChannelSetting(channel);
	if (chat.kind !== "channel") { throw new Error(`${channel} is no channel`); }
	return () => ({chat: chat.id, maintenance: null, server});
}
