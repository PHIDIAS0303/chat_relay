// The plugin's Discord side. Everything that talks to Discord, and every import of discord.js,
// is in this folder. The rest of the plugin imports from this file only.

export {DiscordBot, MAX_MESSAGE_LENGTH, type BotLogger, type DiscordMessage, type SendOutcome} from "./bot.js";
export {EmojiRateLimit, type ApplicationEmoji, type EmojiSession} from "./emojis.js";
export {describeAccess, refusalCodes, type ChannelAccess} from "./access.js";
