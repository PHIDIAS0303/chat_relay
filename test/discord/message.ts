import type {Message} from "discord.js";

type Fake = Pick<Message, "system" | "channelId" | "content" | "cleanContent"> & {
	author: Pick<Message["author"], "bot" | "username">;
	member: {displayName: string} | null;
	inGuild(): boolean;
};

/** A line somebody wrote in a server, with what the relay reads. The cast is for the rest of discord.js's class. */
export const discordMessage = (over: Partial<Fake> = {}) => {
	const message: Fake = {
		author: {bot: false, username: "ada"}, member: {displayName: "Ada"}, inGuild: () => true, system: false,
		channelId: "111111111111111111", content: "hello", cleanContent: "hello", ...over,
	};
	return message as Message;
};
