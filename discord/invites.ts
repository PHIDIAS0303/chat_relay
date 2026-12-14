import {RESTJSONErrorCodes} from "discord.js";
import type {ChannelPlace, CheckVerdict} from "../index.js";
import {parseInviteSetting, type InviteCode} from "../lib/invites.js";

// Where an invite leads, asked of Discord. What an invite setting is, and how one is read,
// is in lib/invites.ts, which the dashboard page shares.

/** What Discord says about an invite, for whoever asked from the dashboard. */
export interface InviteCheck {
	/** `ok` when the link leads to a server. It may still be about to expire: see `expiresAt`. */
	readonly verdict: CheckVerdict;
	/** Why it was refused, in a word or two. Null unless `refused`. */
	readonly brief: string | null;
	/** Why the link cannot be used, in full. Empty when `ok`. */
	readonly problems: readonly string[];
	/** The server the link leads to, and the channel a new member lands in. */
	readonly place: ChannelPlace | null;
	readonly members: number | null;
	readonly online: number | null;
	/** When the link stops working, as Discord wrote it, or null when it never does. */
	readonly expiresAt: string | null;
}

/** Asks Discord for an invite, with the member counts. Rejects as the REST client does. */
export type InviteReader = (code: InviteCode) => Promise<unknown>;

// What Discord answers for a link that leads nowhere, by its JSON error code: "Unknown Invite"
// for a code it never issued or that was revoked, "Invite is expired." for one that ran out.
const DEAD_INVITES: Partial<Record<number, {readonly problem: string, readonly brief: string}>> = {
	[RESTJSONErrorCodes.UnknownInvite]: {problem: "it does not exist", brief: "doesn't exist"},
	[RESTJSONErrorCodes.InviteIsExpired]: {problem: "it has expired", brief: "expired"},
};

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const count = (value: unknown): number | null => (typeof value === "number" ? value : null);

/**
 * Check an invite link as it was typed: that it is one, and that Discord knows it. Discord's
 * reply is read field by field, because it is whatever Discord sent.
 */
export async function checkInvite(raw: unknown, read: InviteReader | null): Promise<InviteCheck> {
	const ended = (verdict: CheckVerdict, brief: string | null, problem: string): InviteCheck => (
		{verdict, brief, problems: [problem], place: null, members: null, online: null, expiresAt: null}
	);
	const refused = (brief: string, problem: string) => ended("refused", brief, problem);
	const unchecked = (problem: string) => ended("unchecked", null, problem);

	const setting = parseInviteSetting(raw);
	if (setting.kind === "unset") { return refused("invalid", "no invite code is entered"); }
	if (setting.kind === "off") { return refused("invalid", '"off" prints no invite, so there is no code to check'); }
	if (setting.kind === "invalid") { return refused("invalid", `the value ${setting.problem}`); }
	if (!read) { return unchecked("the bot is not connected to Discord"); }

	let invite: Record<string, unknown>;
	try {
		invite = (await read(setting.code) ?? {}) as Record<string, unknown>;
	} catch (err) {
		const dead = DEAD_INVITES[Number((err as {code?: unknown} | null)?.code)];
		if (dead) { return refused(dead.brief, dead.problem); }

		const reason = err instanceof Error ? err.message : String(err);
		return unchecked(`Discord could not be asked about it (${reason})`);
	}

	const guild = invite["guild"] as Record<string, unknown> | null | undefined;
	const guildId = text(guild?.["id"]);
	const guildName = text(guild?.["name"]);
	if (!guildId || !guildName) { return refused("not a server", "it is not an invite to a server"); }

	const channel = invite["channel"] as Record<string, unknown> | null | undefined;
	return {
		verdict: "ok",
		brief: null,
		problems: [],
		place: {
			channelName: text(channel?.["name"]) ?? "",
			guildId,
			guildName,
			guildIcon: text(guild?.["icon"]),
		},
		members: count(invite["approximate_member_count"]),
		online: count(invite["approximate_presence_count"]),
		expiresAt: text(invite["expires_at"]),
	};
}
