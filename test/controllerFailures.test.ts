import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {DiscordBot} from "../discord/index.js";
import {PackIconDoctorRequest} from "../index.js";
import {startController} from "./controller.js";

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(DiscordBot.prototype, "connect").mockResolvedValue(true);
	vi.spyOn(DiscordBot.prototype, "listen").mockResolvedValue(true);
	vi.spyOn(DiscordBot.prototype, "emojiSession").mockReturnValue({
		generation: Symbol("bot"), applicationId: "111111111111111111", create: vi.fn(),
		list: async () => { throw new Error("no list"); },
	});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

it("writes the cause of a failed emoji check in the controller log", async () => {
	vi.stubEnv("CHAT_RELAY_ICON_RECONCILE", "false");
	const {call, logger} = await startController();
	await call(new PackIconDoctorRequest(42));
	expect(logger.warn).toHaveBeenCalledWith(
		"[Chat Relay] Check Discord application access and retry the inventory read. Reason: no list");
});
