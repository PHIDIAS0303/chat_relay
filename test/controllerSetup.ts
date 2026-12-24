import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, beforeEach, vi} from "vitest";
import {DiscordBot, type ChannelAccess} from "../discord/index.js";
import type {InviteCheckResult} from "../index.js";
import type {IconPack} from "../lib/iconPack.js";
import {startController, type InstanceSetup} from "./controller.js";
import {files} from "./publishedIcons.js";

export const CHAT = "111111111111111111";
export const OTHER = "222222222222222222";
export const GUILD = "333333333333333333";
export const NOW = new Date("2026-03-04T05:06:07.000Z");

/** Give each test a stopped clock and an empty directory, and undo what it replaced. */
export function isolated() {
	beforeEach(async () => {
		files.directory = await mkdtemp(join(tmpdir(), "chat-relay-controller-"));
		vi.useFakeTimers({now: NOW, toFake: ["Date", "performance", "setTimeout", "clearTimeout"]});
	});
	afterEach(async () => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		await rm(files.directory, {recursive: true, force: true});
	});
}

/** A connected bot that finds every channel on one server and accepts every line. */
function stubBot() {
	const place = {guildId: GUILD, guildName: "Factory", guildIcon: null, channelName: "chat"};
	const inspect = vi.fn(async (_channel: string): Promise<ChannelAccess> => ({label: "#chat", problems: [], place}));
	const {prototype} = DiscordBot;
	return {
		inspect,
		connect: vi.spyOn(prototype, "connect").mockResolvedValue(true),
		listen: vi.spyOn(prototype, "listen").mockResolvedValue(true),
		inspector: vi.spyOn(prototype, "inspector").mockReturnValue(inspect),
		send: vi.spyOn(prototype, "send").mockResolvedValue({sent: 1}),
		checkChannel: vi.spyOn(prototype, "checkChannel").mockResolvedValue({
			verdict: "ok", brief: null, label: "#chat", problems: [], place,
		}),
		checkInvite: vi.spyOn(prototype, "checkInvite").mockResolvedValue(invited("Factory")),
	};
}

export const invited = (guildName: string): InviteCheckResult => ({
	verdict: "ok", brief: null, problems: [], members: null, online: null, expiresAt: null,
	place: {guildId: GUILD, guildName, guildIcon: null, channelName: "chat"},
});

export async function setup(
	settings: Record<string, unknown> = {}, instances: InstanceSetup[] = [{id: 1}], packs: IconPack[] = [],
	others: Record<string, unknown> = {},
) {
	const bot = stubBot();
	const cluster = await startController({
		settings: {"chat_relay.default_channel_id": CHAT, "chat_relay.message_template": "{content}", ...settings},
		instances, packs, others,
	});
	const logged = () => Object.values(cluster.logger).flatMap(({mock}) => mock.calls.flat());
	return {...cluster, bot, logged};
}
