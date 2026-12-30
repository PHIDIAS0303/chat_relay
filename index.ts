import type * as lib from "@clusterio/lib";
import {BotStatusRequest} from "./lib/botStatus.js";
import {
	ActiveModPackEvent, ChatEvent, ChatFromDiscordEvent, DEFAULT_GAME_PREFIX, InviteNoticeEvent,
} from "./lib/chatMessages.js";
import {
	AppEmojiNamesRequest, ApplyIconSyncRequest, ExternalEmojisRequest, IconJobRequest, IconPacksRequest,
	IconThumbnailsRequest, ImageExportRequest, PackIconDoctorRequest, PlanIconSyncRequest, RemoveAppIconRequest,
	RemoveEmojiRequest, RemoveServerIconRequest, RenameEmojiRequest,
} from "./lib/iconMessages.js";
import {IconDoctorRequest} from "./lib/iconReport.js";
import {
	CheckChannelRequest, CheckInviteRequest, FindPeopleRequest, ListChannelsRequest, ListRolesRequest,
	ListServersRequest,
} from "./lib/lookupMessages.js";
import {pluginTemplates} from "./lib/pluginTemplates.js";
import {transferFields} from "./lib/templates.js";
import {chat} from "./lib/events/chat.js";
import type {Builtin} from "./lib/events/catalog.js";
import {ControllerSettingsSaveRequest, InstanceSettingsSaveRequest} from "./lib/settingsMessages.js";
import {
	noticeFields, LayeredTestRequest, PluginTemplatesRequest,
	PluginTemplateSourcesRequest, PluginNoticesRequest, TestNotificationRequest,
	type NoticeFields,
} from "./lib/notices.js";
import {
	DiscordCommandReviewRequest, DiscordCommandsRequest, RunCommandRequest, SaveDiscordCommandRequest,
} from "./lib/commandMessages.js";
import {DISCORD_COMMANDS, type Commands} from "./lib/discordCommands.js";
import {
	CHECK_CHANNEL_PERMISSION, MANAGE_COMMANDS_PERMISSION, MANAGE_ICONS_PERMISSION, REMOVE_APP_ICON_PERMISSION,
	REMOVE_EMOJI_PERMISSION,
	REMOVE_SERVER_ICON_PERMISSION, RENAME_EMOJI_PERMISSION, SERVER_EMOJI_PERMISSION,
} from "./lib/permissions.js";
import {AtlasShareRequest, DEFAULT_PING_MODE, PING_MODES, type PingMode} from "./lib/pings.js";
import {choices, type Choices, PLUGIN_NOTIFICATIONS} from "./lib/pluginSettings.js";

// Shared declarations for the chat relay plugin.
// The modules re-exported here must not import this file, which would make them circular.
export {
	BotStatus, BotStatusRequest, MAX_TOKEN_LENGTH, botAvatarUrl, botView, cleanTokenInput, discordImageUrl,
	type BotState, type BotView, type BotViewInput, type InboundState,
} from "./lib/botStatus.js";
export {
	ActiveModPackEvent, ChatEvent, ChatFromDiscordEvent, DEFAULT_GAME_PREFIX, InviteNoticeEvent, MAX_INBOUND_LENGTH,
	packLabel, sanitiseForFactorio,
	type Achievement, type ChatKind, type NotificationCard,
} from "./lib/chatMessages.js";
export {
	AppEmojiNamesRequest, ApplyIconSyncRequest, ExternalEmojisRequest, IconJobRequest, IconPacksRequest, IconRefSchema,
	IconThumbnailsRequest, ImageExportRequest, NAME_BATCH, PackIconDoctorRequest, PlanIconSyncRequest,
	RemoveAppIconRequest, RemoveEmojiRequest, RemoveServerIconRequest, RenameEmojiRequest, RESERVED_EMOJI_NAME,
	THUMBNAIL_BATCH,
	type AppNameChange, type ExternalEmojis, type IconJob, type IconReview, type ImageExport,
} from "./lib/iconMessages.js";
export {EMOJI_NAME} from "./lib/iconReport.js";
export {
	ChannelCheckResult, ChannelListResult, CheckChannelRequest, CheckInviteRequest, InviteCheckResult,
	ListChannelsRequest, ListServersRequest, ServerListResult,
	type ChannelEntry, type ChannelKind, type ChannelPlace, type CheckVerdict, type ServerEntry,
} from "./lib/lookupMessages.js";
export {
	MAINTENANCE_FIELDS, MAX_TEMPLATE_LENGTH, NOTICE_KINDS, NOTICES, PluginNoticesRequest, TestNotificationRequest,
	mapNotices, LayeredTestRequest, PluginTemplatesRequest,
	PluginTemplateSourcesRequest, type PluginTemplateNotice, type SharedVariable,
	type NoticeKind, type PluginNotice, type TestKind,
} from "./lib/notices.js";
export {
	CHECK_CHANNEL_PERMISSION, MANAGE_COMMANDS_PERMISSION, MANAGE_ICONS_PERMISSION, REMOVE_APP_ICON_PERMISSION,
	REMOVE_EMOJI_PERMISSION,
	REMOVE_SERVER_ICON_PERMISSION, RENAME_EMOJI_PERMISSION, SERVER_EMOJI_PERMISSION,
	checkEmojiRemove, checkEmojiRename, checkIconManager, checkIconPlanner,
} from "./lib/permissions.js";

type PairedFields = Record<Extract<Builtin, {binding: {type: "paired"}}>["binding"]["field"], string | null>;

declare module "@clusterio/lib" {
	interface ControllerConfigFields extends NoticeFields, PairedFields {
		[PLUGIN_NOTIFICATIONS]: Choices;
		[DISCORD_COMMANDS]: Commands;
		"chat_relay.discord_bot_token": string | null;
		"chat_relay.default_channel_id": string | null;
		"chat_relay.default_server_id": string | null;
		[chat.binding.direction]: boolean;
		"chat_relay.discord_to_factorio": boolean;
		"chat_relay.separate_maintenance_channel": boolean;
		"chat_relay.default_maintenance_channel_id": string | null;
		"chat_relay.discord_invite": string | null;
		"chat_relay.in_game_prefix": string | null;
		"chat_relay.ping_coordinates": PingMode;
		"chat_relay.ping_maps": boolean;
		"chat_relay.message_template": string;
		[chat.binding.field]: string | null;
		"chat_relay.plugin_templates": string | null;
		"chat_relay.detect_transfers": boolean;
	}

	interface InstanceConfigFields {
		"chat_relay.channel_id": string | null;
		"chat_relay.maintenance_channel_id": string | null;
	}

	interface Permissions {
		"chat_relay.channel.check": never;
		"chat_relay.icons.manage": never;
		"chat_relay.server_emojis.manage": never;
		"chat_relay.server_emojis.remove": never;
		"chat_relay.emojis.rename": never;
		"chat_relay.emojis.remove": never;
		"chat_relay.icons.remove": never;
		"chat_relay.commands.manage": never;
	}
}

/** Template for chat lines sent to Discord, and what stands in for one without `{content}`. */
export const DEFAULT_TEMPLATE = "[{instance_name}] {content}";

export const plugin: lib.PluginDeclaration = {
	name: "chat_relay",
	title: "Chat Relay",
	description: "Bidirectional chat relay between Factorio and Discord.",
	instanceEntrypoint: "dist/node/instance.js",
	migrationEntrypoint: "dist/node/migration.js",
	controllerEntrypoint: "dist/node/controller.js",
	ctlEntrypoint: "dist/node/ctl.js",
	webEntrypoint: "./web",
	// The plugin's own page. Listed here so the controller serves the dashboard at this address.
	routes: ["/chat_relay"],
	// Every setting is entered on the plugin's own page, which looks each value up before it is
	// saved. So the fields are hidden from the config pages, where only Load Plugin is left.
	// `clusterioctl` sets them as before.
	controllerConfigFields: {
		[PLUGIN_NOTIFICATIONS]: {
			title: "Plugin notifications",
			description: "Enabled and maintenance switches by plugin and event name.",
			type: "object", initialValue: {}, hidden: true,
			validator: value => { choices(value); },
		},
		[DISCORD_COMMANDS]: {
			title: "Discord commands",
			description: "Commands that people in Discord can run in a game. Saved on the Chat Relay page.",
			// Only the controller writes it, after SaveDiscordCommandRequest has checked who asks.
			type: "object", initialValue: {}, hidden: true, readonly: ["controller"],
		},
		"chat_relay.discord_bot_token": {
			title: "Discord Bot Token",
			description: "API Token",
			type: "string",
			// Empty until a token is stored. Clusterio refuses a field that is neither optional
			// nor has an initial value.
			optional: true,
			credential: ["controller"],
			hidden: true,
		},
		"chat_relay.default_channel_id": {
			title: "Default Discord Channel",
			description:
				"Channel ID used by every instance that does not set chat_relay.channel_id in its own" +
				' config. Empty or "off" for none.',
			type: "string",
			optional: true,
			hidden: true,
		},
		"chat_relay.default_server_id": {
			title: "Default Discord server", type: "string", optional: true, hidden: true,
			description: "Server ID for the channel picker and maintenance routing without a regular channel.",
		},
		[chat.binding.direction]: {
			title: "Factorio to Discord", type: "boolean", initialValue: true, hidden: true,
			description: "Relay player chat and shouts to Discord.",
		},
		"chat_relay.discord_to_factorio": {
			title: "Discord to Factorio", type: "boolean", initialValue: true, hidden: true,
			description: "Relay messages from the regular Discord channel to running games.",
		},
		"chat_relay.separate_maintenance_channel": {
			title: "Separate maintenance channel",
			description: "Allow selected notifications to go to a second channel on the same Discord server.",
			type: "boolean",
			initialValue: false,
			hidden: true,
		},
		"chat_relay.default_maintenance_channel_id": {
			title: "Default maintenance channel",
			description: "Discord channel for selected notifications, including host notices when selected.",
			type: "string",
			optional: true,
			hidden: true,
		},
		"chat_relay.discord_invite": {
			title: "Discord Invite",
			description:
				"Code of the Discord invite, the part after https://discord.gg/. The link is shown to each" +
				" player who joins, on every instance. Empty for none.",
			type: "string",
			optional: true,
			hidden: true,
		},
		"chat_relay.in_game_prefix": {
			title: "In-game prefix",
			description: "Plain text before the Discord author in Factorio. Clear to hide the prefix.",
			type: "string",
			optional: true,
			initialValue: DEFAULT_GAME_PREFIX,
			hidden: true,
		},
		"chat_relay.message_template": {
			title: "Message Template",
			description:
				"Template for Discord chat and notifications. {content} is the message and {instance_name}" +
				" is the instance or host name. {host_name} shows the host. Add {datetime} for the time in" +
				" each reader’s time zone, or pick one of Discord's styles: {datetime:t} {datetime:T}" +
				" {datetime:d} {datetime:D} {datetime:f} {datetime:F} {datetime:s} {datetime:S}" +
				" {datetime:R}. Use {utctime:T} for UTC." +
				" A template without {content} is ignored.",
			type: "string",
			initialValue: DEFAULT_TEMPLATE,
			hidden: true,
		},
		[chat.binding.field]: {
			title: "Player chat template",
			description: "For chat and /shout, use {user} for the sender and {content} for the message." +
				" Leave empty to use the message template.",
			type: "string",
			optional: true,
			hidden: true,
		},
		"chat_relay.ping_coordinates": {
			title: "Ping coordinates",
			description: "Hide GPS tags, keep them or show coordinates.",
			type: "string",
			enum: [...PING_MODES],
			initialValue: DEFAULT_PING_MODE,
			hidden: true,
		},
		"chat_relay.ping_maps": {
			title: "Ping maps",
			description: "Attach a map to coordinates when the operator has configured an Atlas share.",
			type: "boolean", initialValue: true, hidden: true,
		},
		"chat_relay.plugin_templates": {
			validator: value => { pluginTemplates(value); },
			title: "Plugin message templates", description: "Event wording and field signatures by plugin and event.",
			type: "string", optional: true, hidden: true,
		},
		"chat_relay.detect_transfers": {
			title: "Combine player transfers and reconnects",
			description: "Combine nearby departures and arrivals only for destinations that receive both.",
			type: "boolean", initialValue: true, hidden: true,
		},
		...transferFields(),
		...noticeFields(),
	},
	instanceConfigFields: {
		"chat_relay.maintenance_channel_id": {
			title: "Maintenance channel",
			description: "Channel for selected notifications. Empty inherits the default on the same server.",
			type: "string",
			optional: true,
			hidden: true,
		},
		"chat_relay.channel_id": {
			title: "Discord Channel",
			description:
				"Channel ID this instance relays chat to and from. Empty uses the controller's" +
				' chat_relay.default_channel_id; "off" relays nothing for this instance. Anyone who may' +
				" edit this instance's config can connect it to any channel the bot is in.",
			type: "string",
			optional: true,
			hidden: true,
		},
	},
	messages: [
		PluginNoticesRequest, PluginTemplatesRequest,
		PluginTemplateSourcesRequest, ControllerSettingsSaveRequest, InstanceSettingsSaveRequest, LayeredTestRequest,
		DiscordCommandsRequest, DiscordCommandReviewRequest, SaveDiscordCommandRequest, RunCommandRequest,
		IconDoctorRequest,
		IconPacksRequest,
		ExternalEmojisRequest,
		RenameEmojiRequest,
		RemoveAppIconRequest,
		RemoveServerIconRequest,
		RemoveEmojiRequest,
		AppEmojiNamesRequest,
		PackIconDoctorRequest,
		IconThumbnailsRequest,
		PlanIconSyncRequest,
		ApplyIconSyncRequest,
		IconJobRequest,
		ImageExportRequest,
		BotStatusRequest,
		AtlasShareRequest,
		ActiveModPackEvent,
		ChatEvent,
		ChatFromDiscordEvent,
		CheckChannelRequest,
		CheckInviteRequest,
		InviteNoticeEvent,
		ListChannelsRequest,
		FindPeopleRequest,
		ListRolesRequest,
		ListServersRequest,
		TestNotificationRequest,
	],
	permissions: [
		{
			name: MANAGE_COMMANDS_PERMISSION,
			title: "Manage Discord commands",
			description: "Choose which commands people in Discord can run in a game. Saving also needs Send RCON. " +
				"Shows the roles and members of the Discord servers that the bot is on.",
			grantByDefault: false,
		},
		{
			name: REMOVE_SERVER_ICON_PERMISSION,
			title: "Remove registered server emojis",
			description: "Allow server icon managers to permanently delete registered Discord server emojis.",
			grantByDefault: false,
		},
		{
			name: REMOVE_APP_ICON_PERMISSION,
			title: "Remove registered app emojis",
			description: "Allow icon managers to permanently delete shared Discord app emojis.",
			grantByDefault: false,
		},
		{
			name: REMOVE_EMOJI_PERMISSION,
			title: "Remove external Discord emojis",
			description: "Allow managers with rename access to permanently remove external emojis.",
			grantByDefault: false,
		},
		{
			name: RENAME_EMOJI_PERMISSION,
			title: "Rename Discord emojis",
			description: "Allow icon managers to list and rename other emojis and migrate legacy app emoji names.",
			grantByDefault: false,
		},
		{
			name: SERVER_EMOJI_PERMISSION,
			title: "Manage Discord server emojis",
			description: "Allow icon managers to review and add emojis for everyone on a selected Discord server.",
			grantByDefault: false,
		},
		{
			name: MANAGE_ICONS_PERMISSION,
			title: "Manage Discord application icons",
			description: "Review and upload selected game icons to the bot application with controller edit access.",
			grantByDefault: false,
		},
		{
			name: CHECK_CHANNEL_PERMISSION,
			title: "Check Discord channels and invites",
			description:
				"See on the Chat Relay page whether the bot is connected and as whom, the Discord servers the" +
				" bot is in with the channels it can read and send in, the name of any channel the bot can be" +
				" asked about, and where an invite link leads.",
			grantByDefault: false,
		},
	],
	features: [
		"ScriptCommands",
	],
};
