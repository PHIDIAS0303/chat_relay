import {isDiscordId} from "./channels.js";

/** Discord's bot authorization link. The optional server is a suggestion, never a restriction. */
export function botInviteUrl(botId?: string | null, serverId?: string): string | undefined {
	if (!botId || !isDiscordId(botId)) { return undefined; }

	const url = new URL("https://discord.com/oauth2/authorize");
	url.searchParams.set("client_id", botId);
	url.searchParams.set("scope", "bot");
	// View Channel, Send Messages and Embed Links. File attachments remain optional.
	url.searchParams.set("permissions", "19456");
	if (serverId && isDiscordId(serverId)) { url.searchParams.set("guild_id", serverId); }
	return url.href;
}

// The Discord invite that is printed to a player who joins.
//
// The setting is the invite's code, the last part of its link: the rest of the link is always
// the same. Like a channel setting it reaches the plugin as whatever was typed, so it comes in
// as `unknown` and `parseInviteSetting` is the only place that turns one into an `InviteCode`.
// A whole link is read too, for one that was pasted. What is printed in the game is built from
// the code, never the text that was typed.
//
// Nothing here imports Clusterio or discord.js, so it runs on plain data.
//

/** The code of a Discord invite that passed `parseInviteSetting`. Nothing else produces one. */
export type InviteCode = string & {readonly __inviteCode: true};

/** One invite setting, read from the config. */
export type InviteSetting =
	| {readonly kind: "unset"}
	| {readonly kind: "off"}
	| {readonly kind: "invite", readonly code: InviteCode}
	| {readonly kind: "invalid", readonly problem: string};

// Discord lets a server choose a code of up to 25 characters; the ones it makes up are shorter.
export const MAX_INVITE_CODE_LENGTH = 32;

// The addresses Discord gives invites out under, with or without `https://`.
const LINK_PREFIX = String.raw`(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/`;
const LINK_PREFIX_RE = new RegExp(`^${LINK_PREFIX}`, "i");
// A code alone, or after one of those addresses. The code is letters, digits and dashes: a
// vanity code is chosen by the server, a generated one is random.
const INVITE_RE = new RegExp(String.raw`^(?:${LINK_PREFIX})?([A-Za-z0-9-]{2,${MAX_INVITE_CODE_LENGTH}})\/?$`);

/**
 * An invite as it is typed or pasted, cut down to what can be part of a code. A whole link
 * that is pasted leaves its code. Nothing else can get into the link that is printed.
 */
export function cleanInviteInput(typed: string): string {
	const code = typed.trim().replace(LINK_PREFIX_RE, "").split(/[/?#]/)[0] ?? "";
	return code.replace(/[^A-Za-z0-9-]/g, "").slice(0, MAX_INVITE_CODE_LENGTH);
}

const OFF = "off";

const UNSET: InviteSetting = {kind: "unset"};
const NOT_AN_INVITE = "is not a Discord invite code, such as abc123 from https://discord.gg/abc123";

export function parseInviteSetting(raw: unknown): InviteSetting {
	if (raw === null || raw === undefined) {
		return UNSET;
	}

	if (typeof raw !== "string") {
		return {kind: "invalid", problem: NOT_AN_INVITE};
	}

	const text = raw.trim();

	if (text === "") {
		return UNSET;
	}

	if (text.toLowerCase() === OFF) {
		return {kind: "off"};
	}

	const code = INVITE_RE.exec(text)?.[1];

	return code ? {kind: "invite", code: code as InviteCode} : {kind: "invalid", problem: NOT_AN_INVITE};
}

/** The link as it is printed and shown: always the short form, whatever was typed. */
export function inviteUrl(code: InviteCode): string {
	return `https://discord.gg/${code}`;
}

/**
 * The invite that is printed to every player who joins, on every instance, or null for none:
 * the setting is empty, "off", or not an invite.
 */
export function inviteOf(value: unknown): InviteCode | null {
	const setting = parseInviteSetting(value);

	return setting.kind === "invite" ? setting.code : null;
}

/** Share a single Discord lookup across a burst of joins. Retry missing names sooner than known ones. */
export function inviteServerName(lookup: (code: InviteCode) => Promise<string | undefined>) {
	let cached: {code: InviteCode, until: number, result: Promise<string | undefined>} | undefined;

	return (code: InviteCode) => {
		const now = Date.now();

		if (cached?.code === code && now < cached.until) {
			return cached.result; 
		}

		const result = lookup(code).catch(() => undefined);
		cached = {code, until: now + 60_000, result};
		result.then(name => {
			if (name && cached?.result === result) {
				cached.until = now + 15 * 60_000;
			}
		});
	
		return result;
	};
}
