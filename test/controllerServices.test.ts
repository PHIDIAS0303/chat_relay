import {AssetLibrary, type AssetConnection, type AssetService} from "@solarcloud7/clusterio-asset-library";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {DiscordBot} from "../discord/index.js";
import {ImageExportRequest, TestNotificationRequest} from "../index.js";
import {DEFAULT_CHANNEL} from "../lib/settings.js";
import {modPack, startController} from "./controller.js";
import {publishing} from "./lib/graphicsFixture.js";

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(DiscordBot.prototype, "connect").mockResolvedValue(true);
	vi.spyOn(DiscordBot.prototype, "listen").mockResolvedValue(true);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

it("writes the cause of missing artwork in the controller log", async () => {
	const {provider, open} = publishing();
	open.mockRejectedValue(new Error("service offline"));
	// The library promises its whole service, of which the plugin reads one part.
	vi.spyOn(AssetLibrary, "connect").mockResolvedValue(provider as AssetConnection & AssetService);
	const {call, logger} = await startController({
		settings: {"controller.default_mod_pack_id": 42}, packs: [modPack()],
	});
	expect(await call(new ImageExportRequest())).toMatchObject({achievements: 0, research: 0});
	expect(logger.warn).toHaveBeenCalledWith(
		"[Chat Relay] The artwork catalog for mod pack 42 is unavailable. Reason: service offline");
});

it("writes the cause of a refused test notification in the controller log", async () => {
	const channel = "111111111111111111";
	const problems = ["the bot is not allowed to send messages in it"];
	vi.spyOn(DiscordBot.prototype, "checkChannel").mockResolvedValue(
		{verdict: "refused", brief: "can't send", label: null, problems, place: null});
	const {call, logger} = await startController({settings: {[DEFAULT_CHANNEL]: channel}});
	const request = new TestNotificationRequest("AUTOSAVE", null, channel, null, "222222222222222222", "{content}");
	await expect(call(request)).rejects.toThrow("Reason: can't send.");
	expect(logger.warn).toHaveBeenCalledWith(
		`[Chat Relay] Test notification to channel ${channel} failed. Reason: ${problems[0]}`);
});
