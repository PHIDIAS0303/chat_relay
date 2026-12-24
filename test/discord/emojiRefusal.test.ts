import {DiscordAPIError, HTTPError} from "discord.js";
import {expect, it, vi} from "vitest";
import {applicationEmojis} from "../../discord/emojis.js";

const app = "123456789012345678";
const guild = "345678901234567890";
const emoji = "234567890123456789";

function session(error: Error) {
	const fail = vi.fn(async () => { throw error; });
	return applicationEmojis(app, "fake", {get: fail, post: fail, patch: fail, delete: fail});
}

const requests: [string, (s: ReturnType<typeof session>) => Promise<unknown>][] = [
	["Discord emoji inventory unavailable", s => s.list()],
	["Server emoji inventory unavailable", s => s.server!.inventory(guild)],
	["Unconfirmed Discord emoji creation", s => s.create("plate", Buffer.alloc(1))],
	["Unconfirmed Discord emoji rename", s => s.rename!(emoji, "plate")],
	["Unconfirmed Discord emoji removal", s => s.remove!(emoji)],
];

it.each(requests)(
	"says how Discord refused, without its answer: %s", async (text, run) => {
		const refused = new DiscordAPIError({code: 50013, message: "secret answer"}, 50013, 403, "GET", "secret", {});
		await expect(run(session(refused))).rejects.toThrow(
			expect.objectContaining({message: `${text} (HTTP 403, Discord code 50013)`}));
		const broken = new HTTPError(502, "secret", "GET", "secret", {});
		await expect(run(session(broken))).rejects.toThrow(
			expect.objectContaining({message: `${text} (HTTP 502)`}));
	},
);

it.each(requests)("names a network failure, without its message: %s", async (text, run) => {
	const reset = Object.assign(new Error("secret"), {code: "ECONNRESET"});
	await expect(run(session(reset))).rejects.toThrow(expect.objectContaining({message: `${text} (ECONNRESET)`}));
	// What discord.js throws when Discord does not answer in time. It has a number as its code too.
	const timeout = new DOMException("secret", "AbortError");
	await expect(run(session(timeout))).rejects.toThrow(expect.objectContaining({message: `${text} (timeout)`}));
	await expect(run(session(new Error("secret")))).rejects.toThrow(expect.objectContaining({message: text}));
});
