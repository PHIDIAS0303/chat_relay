import type * as lib from "@clusterio/lib";

export const CHECK_CHANNEL_PERMISSION = "chat_relay.channel.check";
export const MANAGE_ICONS_PERMISSION = "chat_relay.icons.manage";
export const REMOVE_SERVER_ICON_PERMISSION = "chat_relay.server_emojis.remove";
export const REMOVE_APP_ICON_PERMISSION = "chat_relay.icons.remove";
export const SERVER_EMOJI_PERMISSION = "chat_relay.server_emojis.manage";
export const RENAME_EMOJI_PERMISSION = "chat_relay.emojis.rename";
export const REMOVE_EMOJI_PERMISSION = "chat_relay.emojis.remove";
export const MANAGE_COMMANDS_PERMISSION = "chat_relay.commands.manage";

export function checkPackReader(user: lib.IUser) {
	user.checkPermission("core.controller.get_config");
	user.checkPermission("core.mod_pack.list");
	user.checkPermission(CHECK_CHANNEL_PERMISSION);
}

export function checkIconManager(user: lib.IUser) {
	user.checkPermission("core.controller.update_config");
	user.checkPermission(MANAGE_ICONS_PERMISSION);
}

export function checkIconPlanner(user: lib.IUser, byPack: boolean, serverId?: string) {
	checkIconManager(user);
	if (byPack) { user.checkPermission("core.mod_pack.list"); }
	if (serverId !== undefined) { user.checkPermission(SERVER_EMOJI_PERMISSION); }
}

export function checkEmojiRename(user: lib.IUser, serverId?: string) {
	checkPackReader(user);
	checkIconPlanner(user, false, serverId);
	user.checkPermission(RENAME_EMOJI_PERMISSION);
}

export function checkEmojiRemove(user: lib.IUser, serverId?: string) {
	checkEmojiRename(user, serverId);
	user.checkPermission(REMOVE_EMOJI_PERMISSION);
}
