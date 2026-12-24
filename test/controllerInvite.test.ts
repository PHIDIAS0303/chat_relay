import {describe, expect, it, vi} from "vitest";
import {InviteNoticeEvent, type InviteCheckResult} from "../index.js";
import {invited, isolated, setup} from "./controllerSetup.js";

vi.mock("../lib/exportedIcons.js", () => import("./publishedIcons.js"));
isolated();

describe("The invite", () => {
	const INVITE = "chat_relay.discord_invite";
	const joining = {type: "join", name: "Ada"};
	const notice = (code: string, server?: string) => (
		[{instanceId: 1}, new InviteNoticeEvent("Ada", `https://discord.gg/${code}`, server)]
	);

	it("is sent to the instance a player joins, and for no other player event", async () => {
		const {hooks, records, controller, bot} = await setup({[INVITE]: "abc123"});
		await hooks.playerEvent.invoke(records[0], {type: "leave", name: "Ada"});
		await hooks.playerEvent.invoke(records[0], {type: "import", name: "Ada"});
		expect(bot.checkInvite).not.toHaveBeenCalled();
		await hooks.playerEvent.invoke(records[0], joining);
		expect(controller.sendTo.mock.calls).toEqual([notice("abc123", "Factory")]);
	});

	it.each([null, "off", "not an invite"])("is not looked up or sent when it is %j", async invite => {
		const {hooks, records, controller, bot} = await setup({[INVITE]: invite});
		await hooks.playerEvent.invoke(records[0], joining);
		expect(bot.checkInvite).not.toHaveBeenCalled();
		expect(controller.sendTo).not.toHaveBeenCalled();
	});

	it.each([null, "def456"])("is not sent when it became %j while its server was looked up", async replacement => {
		const {hooks, records, controller, bot} = await setup({[INVITE]: "abc123"});
		const answer = Promise.withResolvers<InviteCheckResult>();
		bot.checkInvite.mockReturnValueOnce(answer.promise);
		const joined = hooks.playerEvent.invoke(records[0], joining);
		await vi.waitFor(() => expect(bot.checkInvite).toHaveBeenCalledWith("abc123"));
		controller.config.set(INVITE, replacement);
		answer.resolve(invited("Old server"));
		await joined;
		expect(controller.sendTo).not.toHaveBeenCalled();

		bot.checkInvite.mockResolvedValueOnce(invited("New server"));
		await hooks.playerEvent.invoke(records[0], joining);
		expect(controller.sendTo.mock.calls).toEqual(replacement ? [notice("def456", "New server")] : []);
	});

	it("is sent without a server name when Discord does not answer, and a stopped instance only warns", async () => {
		const {hooks, records, controller, bot, logger} = await setup({[INVITE]: "abc123"});
		bot.checkInvite.mockRejectedValueOnce(new Error("offline"));
		await hooks.playerEvent.invoke(records[0], joining);
		expect(controller.sendTo.mock.calls).toEqual([notice("abc123")]);
		controller.sendTo.mockRejectedValueOnce(new Error("Instance stopped. Rejected https://discord.gg/abc123"));
		await hooks.playerEvent.invoke(records[0], joining);
		expect(logger.warn).toHaveBeenLastCalledWith(
			"[Chat Relay] Could not send the Discord invite to instance 1.",
		);
	});
});
