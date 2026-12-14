import {describe, expect, it, vi} from "vitest";

import {
	MAX_INVITE_CODE_LENGTH, botInviteUrl, cleanInviteInput, inviteOf, inviteServerName, parseInviteSetting,
} from "../../lib/invites.js";

describe("botInviteUrl", () => {
	const bot = "123456789012345678";
	const server = "987654321098765432";

	it("requests only text relay permissions and lets the user change the suggested server", () => {
		const url = new URL(botInviteUrl(bot, server)!);
		expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
		expect(Object.fromEntries(url.searchParams)).toEqual({
			client_id: bot, scope: "bot", permissions: "3072", guild_id: server,
		});
	});

	it("leaves server selection to Discord without a valid server ID", () => {
		expect(botInviteUrl(bot, "bad&permissions=8")).toBe(botInviteUrl(bot));
		expect(botInviteUrl(bot)).not.toContain("guild_id");
	});

	it("offers no link without a valid bot ID", () => {
		expect(botInviteUrl(null)).toBeUndefined();
		expect(botInviteUrl("bad&permissions=8")).toBeUndefined();
	});
});

describe("parseInviteSetting", () => {
	it.each([
		[" abc123 ", "abc123"],
		["factorio-architects", "factorio-architects"],
		["http://discord.gg/abc123", "abc123"],
		["https://www.discord.com/invite/abc123", "abc123"],
		["discordapp.com/invite/abc123/", "abc123"],
	])("reads the code out of %j", (raw, code) => {
		expect(parseInviteSetting(raw)).toEqual({kind: "invite", code});
	});

	it.each([null, ""])("has no invite for %j", (raw) => {
		expect(parseInviteSetting(raw)).toEqual({kind: "unset"});
	});

	it("reads off as none, however it is written", () => {
		expect(parseInviteSetting(" Off ")).toEqual({kind: "off"});
	});

	it.each([
		"abc 123",
		'abc123") game.print("x',
		"a",
		"a".repeat(MAX_INVITE_CODE_LENGTH + 1),
		"https://example.com/invite/abc123",
		"https://discord.gg.example.com/abc123",
		"https://discord.com/channels/1/2",
		7,
	])("refuses %j", (raw) => {
		expect(parseInviteSetting(raw).kind).toBe("invalid");
	});
});

describe("inviteOf", () => {
	it("is the code of the invite that is set, however it was written", () => {
		expect(inviteOf("abc123")).toBe("abc123");
		expect(inviteOf("https://discord.gg/abc123")).toBe("abc123");
	});

	it.each([null, "", "off", "not a code", 5])("is none for %j", (value) => {
		expect(inviteOf(value)).toBeNull();
	});
});

describe("cleanInviteInput", () => {
	it.each([
		["  factorio  ", "factorio"],
		["https://discord.gg/abc123", "abc123"],
		["discord.com/invite/abc-123/?event=42#top", "abc-123"],
		// Nothing that could turn the printed link into another address, or leave its Lua string.
		['abc"..os.exit()..', "abcosexit"],
		["abc/../../evil", "abc"],
	])("keeps of %j only %j", (typed, kept) => {
		expect(cleanInviteInput(typed)).toBe(kept);
	});

	it("cuts what is typed to the longest code there is", () => {
		const kept = cleanInviteInput("a".repeat(200));

		expect(kept).toHaveLength(MAX_INVITE_CODE_LENGTH);
		expect(parseInviteSetting(kept).kind).toBe("invite");
	});
});

describe("inviteServerName", () => {
	it("shares a lookup across joins and checks a new invite separately", async () => {
		const lookup = vi.fn(async (code: string) => `Server ${code}`);
		const name = inviteServerName(lookup);
		const code = inviteOf("abc")!;

		expect(await Promise.all([name(code), name(code)])).toEqual(["Server abc", "Server abc"]);
		expect(lookup).toHaveBeenCalledTimes(1);
		expect(await name(inviteOf("xyz")!)).toBe("Server xyz");
	});

	it("falls back when Discord is unavailable", async () => {
		const name = inviteServerName(async () => { throw new Error("Unavailable"); });
		expect(await name(inviteOf("abc")!)).toBeUndefined();
	});
});
