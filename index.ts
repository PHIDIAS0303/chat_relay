import {
	emojiNameSchema, GRAPHICS_REVISION, IconCategory, IconDoctorRequest, SelectableCategory, serverIdSchema,
	type IconTarget,
} from "./lib/iconReport.js";
import {DEFAULT_PING_MODE, PING_MODES, type PingMode} from "./lib/pings.js";
import type * as lib from "@clusterio/lib";
import {Type, type Static, type TProperties} from "@sinclair/typebox";
import {choices, type Choices, MAX_PLUGIN_NOTICES, PLUGIN_NOTIFICATIONS} from "./lib/pluginSettings.js";

// Shared declarations for the chat relay plugin.
// `sanitiseForFactorio` is run by the instance, the process that calls game.print: whatever
// publishes a line from Discord, it is cleaned where it is printed.
//

export const CHECK_CHANNEL_PERMISSION = "chat_relay.channel.check";
export const MANAGE_ICONS_PERMISSION = "chat_relay.icons.manage";
export const REMOVE_SERVER_ICON_PERMISSION = "chat_relay.server_emojis.remove";
export const REMOVE_APP_ICON_PERMISSION = "chat_relay.icons.remove";
export const SERVER_EMOJI_PERMISSION = "chat_relay.server_emojis.manage";
export const RENAME_EMOJI_PERMISSION = "chat_relay.emojis.rename";
export const REMOVE_EMOJI_PERMISSION = "chat_relay.emojis.remove";
export {EMOJI_NAME} from "./lib/iconReport.js";
// Protect generated names even if an old registry is no longer present.
export const RESERVED_EMOJI_NAME = /^(?:cr_[a-f0-9]{24}|[a-z0-9_]{1,23}_[a-f0-9]{8})$/i;
export const MAX_TEMPLATE_LENGTH = 200;
export const DEFAULT_GAME_PREFIX = "[discord]";

/** A line somebody wrote in Discord, sent to each instance that prints it. */
export class ChatFromDiscordEvent {
	declare ["constructor"]: typeof ChatFromDiscordEvent;
	static type = "event" as const;
	static src = "controller" as const;
	static dst = "instance" as const;
	static plugin = "chat_relay" as const;
	static permission = null;

	constructor(
		public author_name: string,
		public message: string,
		// Older controllers omit this field (docs/compatibility.md). An explicit empty string hides the label.
		public prefix = DEFAULT_GAME_PREFIX,
	) {}

	static jsonSchema = Type.Object({
		"author_name": Type.String(),
		"message": Type.String(),
		"prefix": Type.Optional(Type.String()),
	});

	static fromJSON(json: Static<typeof ChatFromDiscordEvent.jsonSchema>) {
		return new this(json.author_name, json.message, json.prefix);
	}
}

export const MAX_INBOUND_LENGTH = 400;

// Factorio renders these, so a Discord user could spoof a colour, an item link,
// or a fake speaker line. Whitelist the real tags rather than matching \[.*\],
// which would also eat innocent text like 'array[0]' or '[lol]'.
const RICH_TEXT_RE = new RegExp(
	String.raw`\[/?(?:color|font|item|entity|technology|recipe|fluid|tile|virtual-signal` +
	String.raw`|gps|img|specialisation|achievement|train|planet|space-location|quality` +
	String.raw`|item-group|special-item|armor|train-stop|shortcut|tip|tooltip|space-platform|asteroid-chunk|space-age` +
	String.raw`)(?:=[^\]]*)?\]`,
	"gi",
);

/** Make arbitrary text safe to print in-game. Shared by both processes. */
export function sanitiseForFactorio(text: string, limit = MAX_INBOUND_LENGTH): string {
	// Line breaks and tabs become a space and the other control chars go, before the tags are
	// looked for: taken out afterwards, one would join the two halves of a tag it was typed in.
	let clean = text
		.replace(/\s+/g, " ")
		.replace(/[\u0000-\u001f\u007f]/g, "");

	// Again until none is left: a tag taken out of the middle of another one, as in
	// `[col[item]or=red]`, leaves a tag behind.
	let before: string;
	do {
		before = clean;
		clean = clean.replace(RICH_TEXT_RE, "");
	} while (clean !== before);

	clean = clean.replace(/ +/g, " ").trim();

	// Code points, not UTF-16 units: emoji paste from Discord is real here, and a
	// lone surrogate in a Lua string sent over stdin is not something I'd trust.
	const chars = Array.from(clean);
	if (chars.length > limit) {
		clean = `${chars.slice(0, limit - 3).join("").trimEnd()}...`;
	}

	return clean;
}

const ChatKindSchema = Type.Union([
	Type.Literal("CHAT"), Type.Literal("JOIN"), Type.Literal("LEAVE"), Type.Literal("KICK"), Type.Literal("AUTOSAVE"),
	Type.Literal("DEATH"), Type.Literal("ACHIEVEMENT"), Type.Literal("ROCKET"), Type.Literal("RESEARCH"),
]);
export type ChatKind = Static<typeof ChatKindSchema>;

const AchievementSchema = Type.Object({
	id: Type.Optional(Type.String({minLength: 1, maxLength: 200})),
	title: Type.String({minLength: 1, maxLength: 200}),
	description: Type.Optional(Type.String({maxLength: 1000})),
	icon: Type.Optional(Type.String({maxLength: 131072})),
});
export type Achievement = Static<typeof AchievementSchema>;

export type NotificationCard = Achievement | {researchIcon: string} | {mapJpeg: Uint8Array};

const ImageExportSchema = Type.Object({
	pack: Type.Optional(Type.String()),
	research: Type.Integer({minimum: 0}),
	achievements: Type.Integer({minimum: 0}),
	researchIcon: AchievementSchema.properties.icon,
	achievementIcon: AchievementSchema.properties.icon,
	ironPlateIcon: AchievementSchema.properties.icon,
});
export type ImageExport = Static<typeof ImageExportSchema>;

// Registry files also contain historical quality sprites and badged items.
export const IconRefSchema = Type.Object({
	category: IconCategory,
	quality: Type.Optional(Type.String({pattern: "^[A-Za-z0-9_.-]{1,128}$"})),
	id: Type.String({minLength: 1, maxLength: 200}),
}, {additionalProperties: false});

const SelectableIcon = Type.Object({
	category: SelectableCategory,
	id: IconRefSchema.properties.id,
}, {additionalProperties: false});

export const THUMBNAIL_BATCH = 16;
const Thumbnails = Type.Array(Type.Union([Type.String({maxLength: 8192}), Type.Null()]), {maxItems: THUMBNAIL_BATCH});

const IconPacks = Type.Array(Type.Object({id: Type.Integer(), name: Type.String()}, {additionalProperties: false}));

function checkPackReader(user: lib.IUser) {
	user.checkPermission("core.controller.get_config");
	user.checkPermission("core.mod_pack.list");
	user.checkPermission(CHECK_CHANNEL_PERMISSION);
}

export class IconPacksRequest {
	declare ["constructor"]: typeof IconPacksRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = checkPackReader;
	static Response = {jsonSchema: IconPacks, fromJSON: (packs: Static<typeof IconPacks>) => packs};
}

function requestedServer(message?: lib.MessageRequest) {
	const data = message?.data;
	return typeof data === "object" && data !== null && "serverId" in data && typeof data.serverId === "string"
		? data.serverId : undefined;
}

export class PackIconDoctorRequest {
	declare ["constructor"]: typeof PackIconDoctorRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission(user: lib.IUser, message?: lib.MessageRequest) {
		checkPackReader(user);
		if (requestedServer(message) !== undefined) {
			checkIconManager(user);
			user.checkPermission(SERVER_EMOJI_PERMISSION);
		}
	}

	static Response = IconDoctorRequest.Response;
	static jsonSchema = Type.Object({
		packId: Type.Integer(), serverId: Type.Optional(serverIdSchema),
	}, {additionalProperties: false});

	constructor(public packId: number, public serverId?: string) {}

	static fromJSON(json: Static<typeof PackIconDoctorRequest.jsonSchema>) {
		return new this(json.packId, json.serverId);
	}
}

// Accept the original instance-scoped messages (docs/compatibility.md) and the dashboard's direct
// pack selection, never both.
function selectionSchema<T extends TProperties>(fields: T) {
	return Type.Union([
		Type.Object({instanceId: Type.Integer(), ...fields}, {additionalProperties: false}),
		Type.Object({packId: Type.Integer(), ...fields}, {additionalProperties: false}),
	]);
}

function targetsPack(message?: lib.MessageRequest) {
	const data = message?.data;
	return typeof data === "object" && data !== null && "packId" in data;
}

class IconSelection {
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	declare readonly instanceId?: number;
	declare readonly packId?: number;

	constructor(target: IconTarget, public selection: Static<typeof IconRefSchema>[]) {
		if (typeof target === "number") { this.instanceId = target; } else { this.packId = target.packId; }
	}

	get target(): IconTarget {
		return this.packId === undefined ? this.instanceId! : {packId: this.packId};
	}
}

/** Read-only previews from one reviewed inventory. No client-supplied path or image data. */
export class IconThumbnailsRequest extends IconSelection {
	declare ["constructor"]: typeof IconThumbnailsRequest;
	static permission(user: lib.IUser, message?: lib.MessageRequest) {
		if (targetsPack(message)) { checkPackReader(user); } else { IconDoctorRequest.permission(user); }
	}

	static Response = {jsonSchema: Thumbnails, fromJSON: (result: Static<typeof Thumbnails>) => result};
	static jsonSchema = selectionSchema({
		revision: Type.String({pattern: GRAPHICS_REVISION.source}),
		selection: Type.Array(SelectableIcon, {minItems: 1, maxItems: THUMBNAIL_BATCH}),
	});

	constructor(target: IconTarget, public revision: string, selection: Static<typeof IconRefSchema>[]) {
		super(target, selection);
	}

	static fromJSON(json: Static<typeof IconThumbnailsRequest.jsonSchema>) {
		return new this("instanceId" in json ? json.instanceId : json, json.revision, json.selection);
	}
}

const IconRows = Type.Array(Type.Object({
	...IconRefSchema.properties,
	action: Type.Union(["create", "retry", "reuse", "conflict", "unavailable"].map(action => Type.Literal(action))),
}));

const serverDestination = {serverId: Type.Optional(serverIdSchema), serverName: Type.Optional(Type.String())};
const IconPlan = Type.Object({
	...serverDestination,
	revision: Type.String(),
	id: Type.String(), expires: Type.Integer(), applicationId: Type.String(), packId: Type.Integer(),
	rows: IconRows, creates: Type.Integer(), remaining: Type.Integer(),
});
export type IconReview = Static<typeof IconPlan>;
const IconResult = Type.Object({
	...serverDestination,
	id: Type.String(), packId: Type.Integer(), instanceId: Type.Optional(Type.Integer()),
	created: Type.Integer(), total: Type.Integer(),
	state: Type.Union(["running", "stopping", "cancelled", "complete", "failed"].map(s => Type.Literal(s))),
});
export type IconJob = Static<typeof IconResult>;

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

const ExternalEmoji = Type.Object({id: serverIdSchema, name: emojiNameSchema}, {additionalProperties: false});
const ExternalInventory = Type.Object({
	applicationId: serverIdSchema, ...serverDestination,
	canRename: Type.Boolean(), emojis: Type.Array(Type.Object({
		...ExternalEmoji.properties, separateQuota: Type.Optional(Type.Boolean()),
	}, {additionalProperties: false})),
}, {additionalProperties: false});
export type ExternalEmojis = Static<typeof ExternalInventory>;

/** Separate from the exported artwork inventory. Return editable external emojis and their quota type. */
export class ExternalEmojisRequest {
	declare ["constructor"]: typeof ExternalEmojisRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission(user: lib.IUser, message?: lib.MessageRequest) {
		checkEmojiRename(user, requestedServer(message));
	}

	static Response = {jsonSchema: ExternalInventory, fromJSON: (result: ExternalEmojis) => result};
	static jsonSchema = Type.Object({serverId: Type.Optional(serverIdSchema)}, {additionalProperties: false});

	constructor(public serverId?: string) {}

	static fromJSON(json: Static<typeof ExternalEmojisRequest.jsonSchema>) {
		return new this(json.serverId);
	}
}

export class RenameEmojiRequest {
	declare ["constructor"]: typeof RenameEmojiRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = ExternalEmojisRequest.permission;
	static Response = {jsonSchema: ExternalEmoji, fromJSON: (result: Static<typeof ExternalEmoji>) => result};
	static jsonSchema = Type.Object({
		applicationId: serverIdSchema, ...serverDestination,
		id: serverIdSchema, oldName: emojiNameSchema, name: emojiNameSchema,
	}, {additionalProperties: false});

	constructor(
		public applicationId: string, public id: string, public oldName: string, public name: string,
		public serverId?: string, public serverName?: string,
	) {}

	static fromJSON(json: Static<typeof RenameEmojiRequest.jsonSchema>) {
		return new this(json.applicationId, json.id, json.oldName, json.name, json.serverId, json.serverName);
	}
}

const removalTarget = {applicationId: serverIdSchema, id: serverIdSchema, oldName: emojiNameSchema};

/** Separate from external emoji management. No server or bulk target is accepted. */
export class RemoveAppIconRequest {
	declare ["constructor"]: typeof RemoveAppIconRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission(user: lib.IUser) {
		checkPackReader(user);
		checkIconManager(user);
		user.checkPermission(REMOVE_APP_ICON_PERMISSION);
	}

	static jsonSchema = Type.Object({
		...removalTarget, packId: Type.Integer(), ref: SelectableIcon,
		fingerprint: Type.String({pattern: "^[a-f0-9]{64}$"}),
	}, {additionalProperties: false});

	constructor(
		public applicationId: string, public id: string, public oldName: string,
		public packId: number, public ref: Static<typeof SelectableIcon>, public fingerprint: string,
	) {}

	static fromJSON(json: Static<typeof RemoveAppIconRequest.jsonSchema>) {
		return new this(json.applicationId, json.id, json.oldName, json.packId, json.ref, json.fingerprint);
	}
}

/** The server target is mandatory. This request can never fall back to an app deletion. */
export class RemoveServerIconRequest {
	declare ["constructor"]: typeof RemoveServerIconRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission(user: lib.IUser) {
		checkPackReader(user);
		checkIconManager(user);
		user.checkPermission(SERVER_EMOJI_PERMISSION);
		user.checkPermission(REMOVE_SERVER_ICON_PERMISSION);
	}

	static jsonSchema = Type.Object({
		...RemoveAppIconRequest.jsonSchema.properties,
		serverId: serverIdSchema, serverName: Type.String({minLength: 1}),
	}, {additionalProperties: false});

	constructor(
		public applicationId: string, public id: string, public oldName: string,
		public packId: number, public ref: Static<typeof SelectableIcon>, public fingerprint: string,
		public serverId: string, public serverName: string,
	) {}

	static fromJSON(json: Static<typeof RemoveServerIconRequest.jsonSchema>) {
		return new this(json.applicationId, json.id, json.oldName, json.packId, json.ref, json.fingerprint,
			json.serverId, json.serverName);
	}
}

export class RemoveEmojiRequest {
	declare ["constructor"]: typeof RemoveEmojiRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission(user: lib.IUser, message?: lib.MessageRequest) {
		checkEmojiRemove(user, requestedServer(message));
	}

	static jsonSchema = Type.Union([
		Type.Object(removalTarget, {additionalProperties: false}),
		Type.Object({
			...removalTarget, serverId: serverIdSchema, serverName: Type.String({minLength: 1}),
		}, {additionalProperties: false}),
	]);

	constructor(
		public applicationId: string, public id: string, public oldName: string,
		public serverId?: string, public serverName?: string,
	) {}

	static fromJSON(json: Static<typeof RemoveEmojiRequest.jsonSchema>) {
		const server = "serverId" in json ? json : undefined;
		return new this(json.applicationId, json.id, json.oldName, server?.serverId, server?.serverName);
	}
}

const NameChange = Type.Object({
	id: serverIdSchema, oldName: emojiNameSchema, name: emojiNameSchema,
}, {additionalProperties: false});
export type AppNameChange = Static<typeof NameChange>;
export const NAME_BATCH = 8;

/** App-only. Preview by default. Only controller-computed changes can be applied. */
export class AppEmojiNamesRequest {
	declare ["constructor"]: typeof AppEmojiNamesRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission(user: lib.IUser) { checkEmojiRename(user); }
	static Response = {jsonSchema: Type.Array(NameChange), fromJSON: (result: AppNameChange[]) => result};
	static jsonSchema = Type.Object({
		applicationId: serverIdSchema, packId: Type.Integer(), restore: Type.Boolean(),
		changes: Type.Optional(Type.Array(NameChange, {minItems: 1, maxItems: NAME_BATCH})),
	}, {additionalProperties: false});

	constructor(
		public applicationId: string, public packId: number, public restore: boolean, public changes?: AppNameChange[],
	) {}

	static fromJSON(json: Static<typeof AppEmojiNamesRequest.jsonSchema>) {
		return new this(json.applicationId, json.packId, json.restore, json.changes);
	}
}

/** Only prototype references cross the control link. The controller selects the export and bot. */
export class PlanIconSyncRequest extends IconSelection {
	declare ["constructor"]: typeof PlanIconSyncRequest;
	static permission(user: lib.IUser, message?: lib.MessageRequest) {
		checkIconPlanner(user, targetsPack(message), requestedServer(message));
	}

	static Response = {jsonSchema: IconPlan, fromJSON: (result: Static<typeof IconPlan>) => result};
	static jsonSchema = selectionSchema({
		selection: Type.Array(SelectableIcon, {minItems: 1, maxItems: 2000}), serverId: Type.Optional(serverIdSchema),
	});

	constructor(target: IconTarget, selection: Static<typeof IconRefSchema>[], public serverId?: string) {
		super(target, selection);
	}

	static fromJSON(json: Static<typeof PlanIconSyncRequest.jsonSchema>) {
		return new this("instanceId" in json ? json.instanceId : json, json.selection, json.serverId);
	}
}

export class ApplyIconSyncRequest {
	declare ["constructor"]: typeof ApplyIconSyncRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = checkIconManager;
	static Response = {jsonSchema: IconResult, fromJSON: (result: Static<typeof IconResult>) => result};
	static jsonSchema = Type.Object({
		reviewId: Type.String({pattern: "^[a-f0-9-]{36}$"}),
	}, {additionalProperties: false});

	constructor(public reviewId: string) {}

	static fromJSON(json: Static<typeof ApplyIconSyncRequest.jsonSchema>) {
		return new this(json.reviewId);
	}
}

/** Inspect the signed-in operator's last job or stop that exact job between uploads. */
export class IconJobRequest {
	declare ["constructor"]: typeof IconJobRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = checkIconManager;
	static Response = {
		jsonSchema: Type.Object({job: Type.Optional(IconResult)}),
		fromJSON: (result: {job?: IconJob}) => result,
	};

	static jsonSchema = Type.Object({
		cancelId: Type.Optional(ApplyIconSyncRequest.jsonSchema.properties.reviewId),
	}, {additionalProperties: false});

	constructor(public cancelId?: string) {}

	static fromJSON(json: Static<typeof IconJobRequest.jsonSchema>) {
		return new this(json.cancelId);
	}
}

// Only display data crosses the control link. No provider code or event emission endpoint.
const PluginNoticeSchema = Type.Object({
	owner: Type.String({maxLength: 64}), key: Type.String({maxLength: 129}),
	label: Type.String({maxLength: 64}), description: Type.String({maxLength: 200}),
	sample: Type.String({maxLength: 512}),
}, {additionalProperties: false});
export type PluginNotice = Static<typeof PluginNoticeSchema>;

export class PluginNoticesRequest {
	declare ["constructor"]: typeof PluginNoticesRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = "core.controller.get_config" as const;
	static Response = {
		jsonSchema: Type.Array(PluginNoticeSchema, {maxItems: MAX_PLUGIN_NOTICES}),
		fromJSON: (result: PluginNotice[]) => result,
	};
}

// Only expose the two fixed samples and counts from the preview pack.
export class ImageExportRequest {
	declare ["constructor"]: typeof ImageExportRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = "core.controller.get_config" as const;
	static Response = {
		jsonSchema: ImageExportSchema,
		fromJSON: (result: ImageExport) => result,
	};
}

// Only the fixed preview icon can be requested. Callers cannot supply a path or prototype.
export class AchievementPreviewRequest {
	declare ["constructor"]: typeof AchievementPreviewRequest;
	static type = "request" as const;
	static src = ["control", "controller"] as const;
	static dst = ["controller", "instance"] as const;
	static plugin = "chat_relay" as const;
	static permission = "core.controller.get_config" as const;
	static Response = {
		jsonSchema: Type.Object({icon: AchievementSchema.properties.icon}),
		fromJSON: (result: {icon?: string}) => result,
	};
}

// Older hosts send only the formatted line until they restart. Chat always has a colon
// after the player name, so a player typing a notice cannot match these prefixes.
// See docs/compatibility.md.
function legacyChatKind(message: string): ChatKind {
	if (/^\*\*AUTO SAVE SLOT \d+\*\*$/.test(message)) { return "AUTOSAVE"; }
	const action = /^\*\*`[^`]*`\*\* (joined the game|left the game|was kicked)\b/.exec(message)?.[1];
	if (action === "joined the game") { return "JOIN"; }
	if (action === "left the game") { return "LEAVE"; }
	if (action === "was kicked") { return "KICK"; }
	return "CHAT";
}

const MAX_PACK_LABEL = 200;
export function packLabel(name?: string) {
	const text = name?.trim();
	if (!text || text.length <= MAX_PACK_LABEL) { return text; }
	const chars = Array.from(text);
	return chars.length <= MAX_PACK_LABEL ? text : `${chars.slice(0, MAX_PACK_LABEL - 1).join("")}…`;
}

/** Report the pack actually loaded by Factorio, which can differ from the next startup's configuration. */
export class ActiveModPackEvent {
	declare ["constructor"]: typeof ActiveModPackEvent;
	static type = "event" as const;
	static src = "instance" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = null;
	constructor(public modPack: string) {}
	static jsonSchema = Type.Object({modPack: Type.String({minLength: 1, maxLength: MAX_PACK_LABEL})});
	static fromJSON(json: Static<typeof ActiveModPackEvent.jsonSchema>) {
		return new this(json.modPack);
	}
}

export class ChatEvent {
	declare ["constructor"]: typeof ChatEvent;
	static type = "event" as const;
	static src = "instance" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = null;

	constructor(
		public instance_name: string,
		public datetime: string,
		public message: string,
		public kind: ChatKind = legacyChatKind(message),
		public achievement?: Achievement,
		public technology?: string,
		public atlasWorld?: string,
	) {}

	static jsonSchema = Type.Object({
		"instance_name": Type.String(),
		"datetime": Type.String(),
		"message": Type.String(),
		"kind": Type.Optional(ChatKindSchema),
		"achievement": Type.Optional(AchievementSchema),
		"technology": Type.Optional(Type.String({minLength: 1, maxLength: 200})),
		"atlasWorld": Type.Optional(Type.String({maxLength: 36})),
	});

	static fromJSON(json: Static<typeof ChatEvent.jsonSchema>) {
		return new this(
			json.instance_name, json.datetime, json.message, json.kind,
			json.achievement, json.technology, json.atlasWorld,
		);
	}
}

const channelKind = Type.Union([
	Type.Literal("text"), Type.Literal("voice"), Type.Literal("announcement"), Type.Literal("stage"),
	Type.Literal("thread"),
]);
export type ChannelKind = Static<typeof channelKind>;

/** Where a channel is: its name, and the Discord server it is in. */
export interface ChannelPlace {
	readonly channelName: string;
	readonly kind?: ChannelKind;
	readonly guildId: string;
	readonly guildName: string;
	/** The hash of the server's icon, or null for a server without one. */
	readonly guildIcon: string | null;
}

/**
 * How a lookup ended. `ok`: Discord knows it and it can be used. `refused`: it cannot be used,
 * and asking again gives the same answer. `unchecked`: Discord could not be asked, because the
 * bot is not connected or Discord did not answer, so nothing is known about the value.
 */
export type CheckVerdict = "ok" | "refused" | "unchecked";

const checkVerdict = Type.Union([Type.Literal("ok"), Type.Literal("refused"), Type.Literal("unchecked")]);

/** What Discord says about a channel: whether the bot can use it, and what it is called. */
export class ChannelCheckResult {
	constructor(
		/** `ok` when the bot can read and send there. */
		public verdict: CheckVerdict,
		/** Why it was refused, in a word or two for beside a field. Null unless `refused`. */
		public brief: string | null,
		/** `#channel in Server`, or null when Discord would not say. */
		public label: string | null,
		/** Why the channel cannot be used, in full. Empty when `ok`. */
		public problems: string[],
		/** The parts of `label`, with the server's icon. Null when Discord would not say. */
		public place: ChannelPlace | null,
	) {}

	static jsonSchema = Type.Object({
		"verdict": checkVerdict,
		"brief": Type.Union([Type.String(), Type.Null()]),
		"label": Type.Union([Type.String(), Type.Null()]),
		"problems": Type.Array(Type.String()),
		"place": Type.Union([
			Type.Object({
				"channelName": Type.String(),
				"kind": Type.Optional(channelKind),
				"guildId": Type.String(),
				"guildName": Type.String(),
				"guildIcon": Type.Union([Type.String(), Type.Null()]),
			}),
			Type.Null(),
		]),
	});

	static fromJSON(json: Static<typeof ChannelCheckResult.jsonSchema>) {
		return new this(json.verdict, json.brief, json.label, json.problems, json.place);
	}
}

/** What Discord says about an invite link: where it leads, and when it stops working. */
export class InviteCheckResult {
	constructor(
		/** `ok` when the link leads to a server. */
		public verdict: CheckVerdict,
		/** Why it was refused, in a word or two for beside a field. Null unless `refused`. */
		public brief: string | null,
		/** Why the link cannot be used, in full. Empty when `ok`. */
		public problems: string[],
		/** The server the link leads to, and the channel a new member lands in. */
		public place: ChannelPlace | null,
		public members: number | null,
		public online: number | null,
		/** When the link stops working, as an ISO 8601 time, or null when it never does. */
		public expiresAt: string | null,
	) {}

	static jsonSchema = Type.Object({
		"verdict": checkVerdict,
		"brief": Type.Union([Type.String(), Type.Null()]),
		"problems": Type.Array(Type.String()),
		"place": ChannelCheckResult.jsonSchema.properties.place,
		"members": Type.Union([Type.Number(), Type.Null()]),
		"online": Type.Union([Type.Number(), Type.Null()]),
		"expiresAt": Type.Union([Type.String(), Type.Null()]),
	});

	static fromJSON(json: Static<typeof InviteCheckResult.jsonSchema>) {
		return new this(
			json.verdict, json.brief, json.problems, json.place, json.members, json.online, json.expiresAt,
		);
	}
}

/** Asked by the dashboard: look up the invite whose code is typed in a field, saved or not. */
export class CheckInviteRequest {
	declare ["constructor"]: typeof CheckInviteRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = CHECK_CHANNEL_PERMISSION;
	static Response = InviteCheckResult;

	constructor(
		public invite: string,
	) {}

	static jsonSchema = Type.Object({
		"invite": Type.String(),
	});

	static fromJSON(json: Static<typeof CheckInviteRequest.jsonSchema>) {
		return new this(json.invite);
	}
}

/** Sent to the instance a player joined: print the invite link to that player. */
export class InviteNoticeEvent {
	declare ["constructor"]: typeof InviteNoticeEvent;
	static type = "event" as const;
	static src = "controller" as const;
	static dst = "instance" as const;
	static plugin = "chat_relay" as const;
	static permission = null;

	constructor(
		public player_name: string,
		public invite: string,
		public server_name?: string,
	) {}

	static jsonSchema = Type.Object({
		"player_name": Type.String(),
		"invite": Type.String(),
		"server_name": Type.Optional(Type.String()),
	});

	static fromJSON(json: Static<typeof InviteNoticeEvent.jsonSchema>) {
		return new this(json.player_name, json.invite, json.server_name);
	}
}

/**
 * Asked by the dashboard: look a channel up. The channel is whatever is typed in the field,
 * saved or not. Nothing is posted there.
 */
export class CheckChannelRequest {
	declare ["constructor"]: typeof CheckChannelRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = CHECK_CHANNEL_PERMISSION;
	static Response = ChannelCheckResult;

	constructor(
		public channel: string,
	) {}

	static jsonSchema = Type.Object({
		"channel": Type.String(),
	});

	static fromJSON(json: Static<typeof CheckChannelRequest.jsonSchema>) {
		return new this(json.channel);
	}
}

/** A Discord server the bot is in. */
export interface ServerEntry {
	readonly id: string;
	readonly name: string;
	/** The hash of the server's icon, or null for a server without one. */
	readonly icon: string | null;
}

/** A channel the bot can read and send in. */
export interface ChannelEntry {
	readonly id: string;
	readonly name: string;
	readonly kind?: ChannelKind;
	/** The name of the category the channel is under, or null for one that is under none. */
	readonly category: string | null;
}

/** The servers the bot is in, by name. */
export class ServerListResult {
	constructor(
		/** False when Discord could not be asked: nothing is known, and `servers` is empty. */
		public listed: boolean,
		public servers: ServerEntry[],
	) {}

	static jsonSchema = Type.Object({
		"listed": Type.Boolean(),
		"servers": Type.Array(Type.Object({
			"id": Type.String(),
			"name": Type.String(),
			"icon": Type.Union([Type.String(), Type.Null()]),
		})),
	});

	static fromJSON(json: Static<typeof ServerListResult.jsonSchema>) {
		return new this(json.listed, json.servers);
	}
}

/** Asked by the dashboard: the servers the bot is in, for the dropdown a server is chosen from. */
export class ListServersRequest {
	declare ["constructor"]: typeof ListServersRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = CHECK_CHANNEL_PERMISSION;
	static Response = ServerListResult;

	static jsonSchema = Type.Object({});

	static fromJSON() {
		return new this();
	}
}

/** The channels of one server that the bot can read and send in, in Discord's order. */
export class ChannelListResult {
	constructor(
		/** False when Discord could not be asked: nothing is known, and `channels` is empty. */
		public listed: boolean,
		public channels: ChannelEntry[],
	) {}

	static jsonSchema = Type.Object({
		"listed": Type.Boolean(),
		"channels": Type.Array(Type.Object({
			"id": Type.String(),
			"name": Type.String(),
			"category": Type.Union([Type.String(), Type.Null()]),
			"kind": Type.Optional(channelKind),
		})),
	});

	static fromJSON(json: Static<typeof ChannelListResult.jsonSchema>) {
		return new this(json.listed, json.channels);
	}
}

/** Asked by the dashboard: the channels of a server, for the dropdown a channel is chosen from. */
export class ListChannelsRequest {
	declare ["constructor"]: typeof ListChannelsRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = CHECK_CHANNEL_PERMISSION;
	static Response = ChannelListResult;

	constructor(
		/** The ID of the server. */
		public server: string,
	) {}

	static jsonSchema = Type.Object({
		"server": Type.String(),
	});

	static fromJSON(json: Static<typeof ListChannelsRequest.jsonSchema>) {
		return new this(json.server);
	}
}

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

export type NoticeKind = Exclude<ChatKind, "CHAT"> | "INSTANCE" | "HOST";
export type TestKind = NoticeKind;

function notice<S extends string>(
	suffix: S, label: string, description: string, {enabled = true, maintenance = false} = {},
) {
	return {
		label, description, enabled, maintenance,
		field: `chat_relay.notify_${suffix}` as const,
		bothField: `chat_relay.both_${suffix}` as const,
		maintenanceField: `chat_relay.maintenance_${suffix}` as const,
		templateField: `chat_relay.template_${suffix}` as const,
	};
}

/** The same events, in dashboard order, drive registration, settings, routing and tests. */
export const NOTICES = {
	INSTANCE: notice("instance_status", "Instance status", "Post starts, stops and failed starts.",
		{maintenance: true}),
	JOIN: notice("player_joins", "Player joins", "Post who joined and the online count."),
	HOST: notice("host_connections", "Host connections",
		"Post connections and disconnections using the Default row.", {maintenance: true}),
	LEAVE: notice("player_leaves", "Player leaves", "Post who left and the online count."),
	AUTOSAVE: notice("autosaves", "Autosaves", "Post the filename when an autosave finishes.",
		{enabled: false, maintenance: true}),
	KICK: notice("player_kicks", "Player kicks", "Post who was kicked and the reason given."),
	DEATH: notice("player_deaths", "Player deaths", "Show who died and the cause when known. Requires save patching."),
	ACHIEVEMENT: notice("achievements", "Achievements",
		"Show achievement unlocks reported by Factorio. Requires save patching and an eligible save."),
	ROCKET: notice("rocket_launched", "Rocket launched",
		"Announce each milestone once per force at 1, 2, 5, 10, 20, 50, 100, 200, 500, 1,000, 2,000, 5,000 launches " +
		"and so on. The 1, 2, 5 pattern repeats at each power of ten. Requires save patching."),
	RESEARCH: notice("research_finished", "Research Complete",
		"Announce completed research with its technology icon when available. Requires save patching."),
} as const satisfies Record<NoticeKind, ReturnType<typeof notice>>;

type Notice = typeof NOTICES[NoticeKind];
export const NOTICE_KINDS = Object.keys(NOTICES) as readonly NoticeKind[];

export function mapNotices<T>(select: (notice: Notice) => T): Record<NoticeKind, T> {
	return Object.fromEntries(NOTICE_KINDS.map(kind => [kind, select(NOTICES[kind])])) as Record<NoticeKind, T>;
}

export const MAINTENANCE_FIELDS = mapNotices(item => item.maintenanceField);

type NoticeFields = Record<Notice["field" | "maintenanceField" | "bothField"], boolean>
	& Record<Notice["templateField"], string | null>;

function noticeFields() {
	const flag = (title: string, description: string, initialValue: boolean) => ({
		title, description, type: "boolean" as const, initialValue, hidden: true,
	});
	return Object.fromEntries(Object.values(NOTICES).flatMap(item => {
		const name = item.label.toLowerCase();
		return [
			[item.templateField, {
				title: `Template for ${name}`, type: "string", optional: true, hidden: true,
				description: `Format for ${name}. Include {content} or leave empty to use the shared template.`,
			}],
			[item.field, flag(`Notify ${item.label}`, item.description, item.enabled)],
			[item.bothField, flag(`Both channels for ${name}`,
				`Also send ${name} to the regular channel when routed to maintenance.`, false)],
			[item.maintenanceField, flag(`Maintenance channel for ${name}`,
				`Route ${name} to the maintenance channel when separate routing is enabled.`, item.maintenance)],
		] as const;
	}));
}

/** Only controller editors with channel access can send a sample to the saved route. */
export class TestNotificationRequest {
	declare ["constructor"]: typeof TestNotificationRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission(user: lib.IUser) {
		user.checkPermission("core.controller.update_config");
		user.checkPermission(CHECK_CHANNEL_PERMISSION);
	}

	constructor(
		public kind: TestKind,
		public instanceId: number | null,
		public chat: string | null,
		public maintenance: string | null,
		public server: string,
		public template: string,
		public both?: boolean,
	) {}

	static jsonSchema = Type.Object({
		kind: Type.Union(NOTICE_KINDS.map(kind => Type.Literal(kind))),
		instanceId: Type.Union([Type.Integer(), Type.Null()]),
		chat: Type.Union([Type.String({maxLength: 19}), Type.Null()]),
		both: Type.Optional(Type.Boolean()),
		maintenance: Type.Union([Type.String({maxLength: 19}), Type.Null()]),
		server: Type.String({maxLength: 19}),
		template: Type.String({maxLength: MAX_TEMPLATE_LENGTH}),
		// Older dashboards send this preference. Artwork now follows availability. See docs/compatibility.md.
		researchIcons: Type.Optional(Type.Boolean()),
	});

	static fromJSON(json: Static<typeof TestNotificationRequest.jsonSchema>) {
		return new this(json.kind, json.instanceId, json.chat, json.maintenance, json.server, json.template, json.both);
	}
}

declare module "@clusterio/lib" {
	interface ControllerConfigFields extends NoticeFields {
		[PLUGIN_NOTIFICATIONS]: Choices;
		"chat_relay.discord_bot_token": string | null;
		"chat_relay.default_channel_id": string | null;
		"chat_relay.default_server_id": string | null;
		"chat_relay.factorio_to_discord": boolean;
		"chat_relay.discord_to_factorio": boolean;
		"chat_relay.separate_maintenance_channel": boolean;
		"chat_relay.default_maintenance_channel_id": string | null;
		"chat_relay.discord_invite": string | null;
		"chat_relay.in_game_prefix": string | null;
		"chat_relay.ping_coordinates": PingMode;
		"chat_relay.message_template": string;
		"chat_relay.player_chat_template": string | null;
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
		"chat_relay.factorio_to_discord": {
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
		"chat_relay.player_chat_template": {
			title: "Player chat template",
			description: "For chat and /shout, use {user} for the sender and {content} for the message." +
				" Leave empty to use the message template.",
			type: "string",
			optional: true,
			hidden: true,
		},
		"chat_relay.ping_coordinates": {
			title: "Ping coordinates",
			description: "Hide GPS tags, keep them, show coordinates or add an Atlas map in Discord.",
			type: "string",
			enum: [...PING_MODES],
			initialValue: DEFAULT_PING_MODE,
			hidden: true,
		},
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
		PluginNoticesRequest,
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
		AchievementPreviewRequest,
		BotStatusRequest,
		ActiveModPackEvent,
		ChatEvent,
		ChatFromDiscordEvent,
		CheckChannelRequest,
		CheckInviteRequest,
		InviteNoticeEvent,
		ListChannelsRequest,
		ListServersRequest,
		TestNotificationRequest,
	],
	permissions: [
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
