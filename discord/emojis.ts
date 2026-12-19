import {RateLimitError, REST, Routes} from "discord.js";
import {isDiscordId} from "../lib/channels.js";
import type {RestClient} from "./bot.js";

export interface ApplicationEmoji {
	id: string;
	name: string;
}

export interface EmojiSession {
	readonly generation: symbol;
	readonly applicationId: string;
	list(): Promise<ApplicationEmoji[]>;
	create(name: string, png: Buffer): Promise<ApplicationEmoji>;
}

export class EmojiRateLimit extends Error {
	constructor(readonly retryAfterMs: number) {
		super("Discord emoji rate limit");
	}
}

function emoji(value: unknown): ApplicationEmoji {
	const entry = value as Partial<ApplicationEmoji> | null;
	if (typeof entry?.id !== "string" || !isDiscordId(entry.id) || typeof entry.name !== "string" || !entry.name) {
		throw new Error("Invalid application emoji");
	}
	return {id: entry.id, name: entry.name};
}

/** A dedicated REST queue prevents implicit retries of ambiguous creates and delays to normal chat. */
export function applicationEmojis(applicationId: string, token: string, client?: RestClient): EmojiSession {
	const rest = client ?? new REST({version: "10", retries: 0, rejectOnRateLimit: () => true}).setToken(token);
	const route = Routes.applicationEmojis(applicationId);
	return {
		generation: Symbol("Discord application connection"),
		applicationId,
		async list() {
			const data = await rest.get(route).catch(() => {
				throw new Error("Discord emoji inventory unavailable");
			}) as {items: unknown[]};
			if (!Array.isArray(data?.items)) { throw new Error("Invalid application inventory"); }
			return data.items.map(emoji);
		},
		async create(name, png) {
			try {
				const body = {name, image: `data:image/png;base64,${png.toString("base64")}`};
				return emoji(await rest.post(route, {body}));
			} catch (error) {
				if (error instanceof RateLimitError) { throw new EmojiRateLimit(error.retryAfter); }
				// Do not propagate Discord request bodies or guess whether a timeout succeeded.
				throw new Error("Unconfirmed Discord emoji creation");
			}
		},
	};
}
