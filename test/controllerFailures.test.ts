import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {DiscordBot} from "../discord/index.js";
import {ApplyIconSyncRequest, IconJobRequest, PackIconDoctorRequest} from "../index.js";
import {IconSync} from "../lib/iconSync.js";
import {INSTANCE_CHANNEL} from "../lib/settings.js";
import {operator, startController} from "./controller.js";

const channel = "222222222222222222";
const guild = "333333333333333333";
const minutes = (count: number) => vi.advanceTimersByTimeAsync(count * 60_000);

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

it.each(["application", `server ${guild}`, "servers"])(
	"logs why item icons were not refreshed (%s), once until the reason changes or it works again", async scope => {
		const place = {guildId: guild, guildName: "Factory", guildIcon: null, channelName: "chat"};
		vi.spyOn(DiscordBot.prototype, "inspector").mockReturnValue(
			async () => ({label: "#chat", problems: [], place}));
		let failure = "disk full";
		const attempt = vi.fn((current: string) => {
			if (current === scope && failure) { throw new Error(failure); }
		});
		vi.spyOn(IconSync.prototype, "registeredServers").mockImplementation(async () => {
			attempt("servers");
			return [guild];
		});
		vi.spyOn(IconSync.prototype, "scan").mockImplementation(async (_targets, serverId) => {
			attempt(serverId ? `server ${serverId}` : "application");
			return [];
		});
		const {hooks, logger} = await startController({instances: [{id: 1, settings: {[INSTANCE_CHANNEL]: channel}}]});
		const pass = async (reason: string) => {
			failure = reason;
			attempt.mockClear();
			await minutes(9);
			expect(attempt.mock.calls.filter(([current]) => current === scope).length).toBeGreaterThan(1);
		};
		const line = (reason: string) => (
			`[Chat Relay] Could not refresh item icons. Retrying later. Reason: ${scope}, ${reason}`
		);
		const written = () => logger.warn.mock.calls.flat().filter(text => text.includes("refresh item icons"));
		await pass("disk full");
		await pass("access denied");
		expect(written()).toEqual([line("disk full"), line("access denied")]);
		await pass("");
		await pass("access denied");
		expect(written()).toEqual([line("disk full"), line("access denied"), line("access denied")]);
		await hooks.shutdown.invoke();
	},
);

it("logs why an icon sync failed and does not send the reason to the dashboard", async () => {
	vi.stubEnv("CHAT_RELAY_ICON_RECONCILE", "false");
	vi.spyOn(IconSync.prototype, "pending").mockReturnValue(
		{packId: 42, total: 1, serverId: undefined, serverName: undefined});
	vi.spyOn(IconSync.prototype, "apply").mockRejectedValue(new Error("Stale icon review"));
	const {controller, logger, call} = await startController();
	const ada = operator("ada");
	controller.users.set(ada.id, ada);
	controller.wsServer.controlConnections.set(1, {user: ada});
	await call(new ApplyIconSyncRequest("a1b2c3d4-0000-4000-8000-000000000000"));
	await vi.waitFor(() => expect(logger.warn.mock.calls.flat()).toContain(
		"[Chat Relay] Icon sync a1b2c3d4 by ada failed (0 created). Reason: Stale icon review"));
	const {job} = await call(new IconJobRequest());
	expect(job?.state).toBe("failed");
	expect(JSON.stringify(job)).not.toContain("Stale");
});
