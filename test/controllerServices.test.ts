import {AssetLibrary, type AssetConnection, type AssetService} from "@solarcloud7/clusterio-asset-library";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {DiscordBot} from "../discord/index.js";
import {ImageExportRequest} from "../index.js";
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
