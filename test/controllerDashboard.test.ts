import {Check as matches} from "@sinclair/typebox/value";
import {describe, expect, it, vi} from "vitest";
import {DiscordBot} from "../discord/index.js";
import {BotStatus, BotStatusRequest, CheckChannelRequest, CheckInviteRequest} from "../index.js";
import {isolated, OTHER, setup} from "./controllerSetup.js";

isolated();

describe("What the dashboard asks about Discord", () => {
	const place = {guildId: "444444444444444444", guildName: "Factory", guildIcon: "a1", channelName: "chat"};

	it("is answered for a channel with where it is, or with why it cannot be used", async () => {
		const {call, bot} = await setup();
		const usable = {verdict: "ok" as const, brief: null, label: "#chat in Factory", problems: [], place};
		const refused = {
			verdict: "refused" as const, brief: "no access", label: null, place: null,
			problems: ["the bot may not send messages there"],
		};
		for (const check of [usable, refused]) {
			bot.checkChannel.mockResolvedValueOnce(check);
			const answer = await call(new CheckChannelRequest(OTHER));
			expect(answer).toEqual(check);
			expect(matches(CheckChannelRequest.Response.jsonSchema, answer)).toBe(true);
		}
		expect(bot.checkChannel.mock.calls).toEqual([[OTHER], [OTHER]]);
	});

	it("is answered for an invite with its server, its members and when it ends", async () => {
		const {call, bot} = await setup();
		const check = {
			verdict: "ok" as const, brief: null, problems: [], place, members: 120, online: 7,
			expiresAt: "2026-04-01T00:00:00.000Z",
		};
		bot.checkInvite.mockResolvedValueOnce(check);
		const answer = await call(new CheckInviteRequest("https://discord.gg/abc123"));
		expect(answer).toEqual(check);
		expect(matches(CheckInviteRequest.Response.jsonSchema, answer)).toBe(true);
		expect(bot.checkInvite).toHaveBeenCalledExactlyOnceWith("https://discord.gg/abc123");
	});

	it("is answered for the bot, which starts to listen once its Message Content intent was turned on", async () => {
		const {call, bot} = await setup();
		const status = vi.spyOn(DiscordBot.prototype, "status", "get");
		const connected = (reads: boolean) => (
			new BotStatus("connected", "FactoBot", reads, "555555555555555555", null, reads ? "listening" : "off")
		);
		const intent = vi.spyOn(DiscordBot.prototype, "refreshIntent").mockResolvedValue(false);
		status.mockReturnValue(connected(false));
		bot.listen.mockClear();
		expect(await call(new BotStatusRequest())).toEqual(connected(false));
		expect(bot.listen).not.toHaveBeenCalled();

		intent.mockResolvedValueOnce(true);
		bot.listen.mockImplementationOnce(async () => {
			status.mockReturnValue(connected(true));
			return true;
		});
		const answer = await call(new BotStatusRequest());
		expect(answer).toEqual(connected(true));
		expect(matches(BotStatusRequest.Response.jsonSchema, answer)).toBe(true);
	});
});
