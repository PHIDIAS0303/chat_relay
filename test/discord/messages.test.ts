import type {Message} from "discord.js";
import {describe, expect, it} from "vitest";

import {messageBody, readMessage} from "../../discord/bot.js";

/** A message as discord.js hands it over, with what the relay reads of it. */
function message(over: Record<string, unknown> = {}): Message {
	return {
		author: {bot: false, username: "bob"},
		member: {displayName: "Bob"},
		inGuild: () => true,
		system: false,
		channelId: "111111111111111111",
		content: "<@445403843602153475> come to <#998877665544332211>",
		cleanContent: "@Ada come to #trains",
		...over,
	} as unknown as Message;
}

describe("messageBody", () => {
	it("notifies nobody, so @everyone typed in the game pings no one in Discord", () => {
		expect(messageBody("@everyone free iron at spawn")).toEqual({
			content: "@everyone free iron at spawn",
			// The name the REST API reads. It ignores `allowedMentions`.
			allowed_mentions: {parse: []},
		});
	});
});

describe("readMessage", () => {
	it("reads a line with the names of who and what is mentioned, not their IDs", () => {
		expect(readMessage(message())).toEqual({
			channelId: "111111111111111111",
			authorName: "Bob",
			content: "@Ada come to #trains",
		});
	});

	it("names an author who is no longer a member by their username", () => {
		expect(readMessage(message({member: null}))?.authorName).toBe("bob");
	});

	it.each([
		["a line Discord wrote itself, such as a new thread's", {system: true}],
		["a line by a bot, the relay's own among them", {author: {bot: true, username: "Relay"}}],
		["a direct message", {inGuild: () => false}],
		["a message without text, such as a picture", {content: "", cleanContent: ""}],
	])("does not relay %s", (_what, over) => {
		expect(readMessage(message(over))).toBeNull();
	});
});
