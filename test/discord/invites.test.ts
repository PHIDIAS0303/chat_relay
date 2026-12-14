import {describe, expect, it} from "vitest";

import {checkInvite} from "../../discord/invites.js";

describe("checkInvite", () => {
	const invite = {
		code: "abc123",
		guild: {id: "802", name: "Guild", icon: "hash"},
		channel: {id: "1", name: "welcome"},
		approximate_member_count: 120,
		approximate_presence_count: 14,
		expires_at: "2026-12-17T14:32:00+00:00",
	};

	it("says where the link leads, how many are there and when it stops working", async () => {
		const asked: string[] = [];
		const read = async (code: string) => { asked.push(code); return invite; };

		expect(await checkInvite("https://discord.gg/abc123", read)).toEqual({
			verdict: "ok",
			brief: null,
			problems: [],
			place: {channelName: "welcome", guildId: "802", guildName: "Guild", guildIcon: "hash"},
			members: 120,
			online: 14,
			expiresAt: "2026-12-17T14:32:00+00:00",
		});
		expect(asked).toEqual(["abc123"]);
	});

	it("reads a reply without counts, icon, channel or an end", async () => {
		const bare = {guild: {id: "802", name: "Guild", icon: null}, channel: null};

		expect(await checkInvite("discord.gg/abc123", async () => bare)).toEqual({
			verdict: "ok",
			brief: null,
			problems: [],
			place: {channelName: "", guildId: "802", guildName: "Guild", guildIcon: null},
			members: null,
			online: null,
			expiresAt: null,
		});
	});

	const ended = (verdict: string, brief: string | null, problem: string) => (
		{verdict, brief, problems: [problem], place: null, members: null, online: null, expiresAt: null}
	);

	it.each([
		[10006, "doesn't exist", "it does not exist"],
		[50270, "expired", "it has expired"],
	])("refuses a link Discord answers with %i for", async (code, brief, problem) => {
		const dead = async () => { throw Object.assign(new Error("Discord said no"), {code}); };

		expect(await checkInvite("discord.gg/gone", dead)).toEqual(ended("refused", brief, problem));
	});

	it("refuses an invite that leads to no server", async () => {
		const groupChat = async () => ({code: "abc123", channel: {name: "group"}});

		expect(await checkInvite("discord.gg/abc123", groupChat)).toEqual(
			ended("refused", "not a server", "it is not an invite to a server"),
		);
	});

	it.each([
		["", "no invite code is entered"],
		["off", '"off" prints no invite, so there is no code to check'],
		["abc 123", "the value is not a Discord invite code, such as abc123 from https://discord.gg/abc123"],
	])("refuses %j without asking Discord", async (raw, problem) => {
		let asked = false;
		const read = async () => { asked = true; return invite; };

		expect(await checkInvite(raw, read)).toEqual(ended("refused", "invalid", problem));
		expect(asked).toBe(false);
	});

	it.each([
		["the bot is not connected", null, "the bot is not connected to Discord"],
		[
			"Discord does not answer", async () => { throw new Error("fetch failed"); },
			"Discord could not be asked about it (fetch failed)",
		],
	])("leaves a link unchecked, not refused, when %s", async (_when, read, problem) => {
		expect(await checkInvite("discord.gg/abc123", read)).toEqual(ended("unchecked", null, problem));
	});
});
