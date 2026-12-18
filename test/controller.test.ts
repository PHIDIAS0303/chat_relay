import type {ControllerPluginContext} from "@clusterio/controller";
import {afterEach, expect, it, vi} from "vitest";
import loadController from "../controller.js";
import {TestNotificationRequest} from "../index.js";
import {DiscordBot} from "../lib/discord.js";
import {DEFAULT_CHANNEL} from "../lib/settings.js";
import {Relay} from "../relay.js";

afterEach(() => { vi.restoreAllMocks(); });

it("logs a successful dashboard test only after Discord confirms delivery", async () => {
	const channel = "111111111111111111";
	const server = "222222222222222222";
	const handle = vi.fn();
	const hook = {attach: vi.fn()};
	const logger = {info: vi.fn()};
	const config = {get: (key: string) => (key === DEFAULT_CHANNEL ? channel : null), on: vi.fn()};
	const controller = {
		handle, config, instances: new Map(),
		hooks: {
			playerEvent: hook, instanceConfigFieldChanged: hook, instanceStatusChanged: hook,
			hostConnectionEvent: hook, shutdown: hook,
		},
	};
	vi.spyOn(Relay.prototype, "start").mockResolvedValue(undefined);
	vi.spyOn(DiscordBot.prototype, "checkChannel").mockResolvedValue({
		verdict: "ok", brief: null, label: null, problems: [],
		place: {guildId: server, guildIcon: null, guildName: "Example", channelName: "test"},
	});
	const send = vi.spyOn(DiscordBot.prototype, "send").mockResolvedValueOnce({sent: 0}).mockResolvedValue({sent: 1});
	await loadController({controller, plugin: {name: "chat_relay"}, logger} as unknown as ControllerPluginContext);
	const receive = handle.mock.calls.find(([request]) => request === TestNotificationRequest)![1];
	const test = new TestNotificationRequest("HOST", null, channel, null, server, "{content}");
	await expect(receive(test, {id: 1})).rejects.toThrow(/did not confirm/);
	expect(logger.info).not.toHaveBeenCalled();
	await receive(test, {id: 1});
	expect(send).toHaveBeenLastCalledWith(channel, expect.stringContaining(" -test"));
	expect(logger.info).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Sent HOST test"));
});
