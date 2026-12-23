import {Type, type Static} from "@sinclair/typebox";
import {CHECK_CHANNEL_PERMISSION} from "./permissions.js";

/**
 * Where the bot stands with Discord. `refused`: Discord does not accept the token.
 * `unreachable`: Discord could not be asked, so the token may still be good.
 */
export type BotState = "no_token" | "connecting" | "connected" | "refused" | "unreachable";

/**
 * Whether what is written in Discord arrives. `off`: nothing is to arrive, because the bot is
 * not connected or no instance has a channel. `down`: it should arrive and does not, because
 * Discord would not open the connection it arrives over, or closed it.
 */
export type InboundState = "off" | "connecting" | "listening" | "down";

/** The bot's connection, for the dashboard. No part of the token is in it. */
export class BotStatus {
	constructor(
		public state: BotState,
		/** The bot's name on Discord. Null unless `connected`. */
		public name: string | null,
		/**
		 * Whether the bot has the Message Content intent, which Discord to game needs. Null
		 * when it is not connected or Discord would not say.
		 */
		public readsMessages: boolean | null,
		/** The bot's user ID on Discord. Null unless `connected`. */
		public userId: string | null = null,
		/** The hash of the bot's picture on Discord. Null unless `connected`, and for a bot without one. */
		public avatar: string | null = null,
		public inbound: InboundState = "off",
	) {}

	static jsonSchema = Type.Object({
		"state": Type.Union([
			Type.Literal("no_token"), Type.Literal("connecting"), Type.Literal("connected"),
			Type.Literal("refused"), Type.Literal("unreachable"),
		]),
		"name": Type.Union([Type.String(), Type.Null()]),
		"readsMessages": Type.Union([Type.Boolean(), Type.Null()]),
		"userId": Type.Union([Type.String(), Type.Null()]),
		"avatar": Type.Union([Type.String(), Type.Null()]),
		"inbound": Type.Union([
			Type.Literal("off"), Type.Literal("connecting"), Type.Literal("listening"), Type.Literal("down"),
		]),
	});

	static fromJSON(json: Static<typeof BotStatus.jsonSchema>) {
		return new this(json.state, json.name, json.readsMessages, json.userId, json.avatar, json.inbound);
	}
}

/**
 * What the bot's row on the dashboard shows. `bot`: its picture and name. `field`: the field a
 * token is pasted into. `nothing`: the controller has not said yet how the bot stands.
 * `unknown`: it was asked and did not answer.
 */
export type BotView = "nothing" | "connecting" | "bot" | "field" | "unknown";

export interface BotViewInput {
	/** Whether the controller has answered the question, or refused to. */
	answered: boolean;
	/** Null before the answer, for an account that may not ask, and when no answer came. */
	bot: BotStatus | null;
	/** A new token is being entered: it was asked for, or one is typed. */
	replacing: boolean;
	/** The controller was asked how the bot stands, and the question failed. */
	failed?: boolean;
}

/**
 * The token field is shown only while there is a reason to paste a token: no bot is connected,
 * or the stored token is being replaced. An account that may not ask how the bot stands sees
 * the field alone. A question that failed says nothing about the bot, so the field is not
 * shown for it: a bot that works would look as if it had no token.
 */
export function botView({answered, bot, replacing, failed = false}: BotViewInput): BotView {
	if (replacing) { return "field"; }
	if (!answered) { return "nothing"; }
	if (failed) { return "unknown"; }
	if (bot === null) { return "field"; }
	if (bot.state === "connecting") { return "connecting"; }
	return bot.state === "connected" ? "bot" : "field";
}

/**
 * The address of a picture on Discord's CDN: the `avatars` of a user or the `icons` of a server,
 * by the ID of the one and the hash of the other. Built here from the two values, and only when
 * they look like what Discord issues, so no other address can be loaded.
 */
export function discordImageUrl(
	kind: "avatars" | "icons",
	id: string | null | undefined,
	hash: string | null | undefined,
): string | undefined {
	if (!id || !hash || !/^\d+$/.test(id) || !/^\w+$/.test(hash)) { return undefined; }
	return `https://cdn.discordapp.com/${kind}/${id}/${hash}.png?size=64`;
}

/** The address of the bot's picture. */
export function botAvatarUrl(bot: BotStatus | null): string | undefined {
	return discordImageUrl("avatars", bot?.userId, bot?.avatar);
}

/** Asked by the dashboard: whether the bot is connected to Discord, and as whom. */
export class BotStatusRequest {
	declare ["constructor"]: typeof BotStatusRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = CHECK_CHANNEL_PERMISSION;
	static Response = BotStatus;

	static jsonSchema = Type.Object({});

	static fromJSON() {
		return new this();
	}
}

// A Discord bot token is three runs of letters, digits, dashes and underscores with a dot
// between them, about 70 characters in all.
export const MAX_TOKEN_LENGTH = 128;

/** A token as it is typed or pasted, without what cannot be part of one. */
export function cleanTokenInput(typed: string): string {
	return typed.replace(/[^A-Za-z0-9._-]/g, "").slice(0, MAX_TOKEN_LENGTH);
}
