import type * as lib from "@clusterio/lib";
import {Type, type Static, type TProperties} from "@sinclair/typebox";
import {RESEARCH_PNG_BYTES} from "./iconPack.js";
import {
	emojiNameSchema, GRAPHICS_REVISION, IconCategory, IconDoctorRequest, SelectableCategory, serverIdSchema,
	type IconTarget,
} from "./iconReport.js";
import {
	checkEmojiRemove, checkEmojiRename, checkIconManager, checkIconPlanner, checkPackReader,
	REMOVE_APP_ICON_PERMISSION, REMOVE_SERVER_ICON_PERMISSION, SERVER_EMOJI_PERMISSION,
} from "./permissions.js";

// Protect generated names even if an old registry is no longer present.
export const RESERVED_EMOJI_NAME = /^(?:cr_[a-f0-9]{24}|[a-z0-9_]{1,23}_[a-f0-9]{8})$/i;

const PreviewIcon = Type.Optional(Type.String({maxLength: 131072}));

const ImageExportSchema = Type.Object({
	pack: Type.Optional(Type.String()),
	research: Type.Integer({minimum: 0}),
	achievements: Type.Integer({minimum: 0}),
	researchIcon: Type.Optional(Type.String({maxLength: 4 * Math.ceil(RESEARCH_PNG_BYTES / 3)})),
	achievementIcon: PreviewIcon,
	ironPlateIcon: PreviewIcon,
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
const Thumbnails = Type.Array(Type.Union([Type.String({maxLength: 24576}), Type.Null()]), {maxItems: THUMBNAIL_BATCH});

const IconPacks = Type.Array(Type.Object({id: Type.Integer(), name: Type.String()}, {additionalProperties: false}));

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
		size: Type.Optional(Type.Literal(64)),
	});

	constructor(target: IconTarget, public revision: string, selection: Static<typeof IconRefSchema>[],
		public size?: 64) {
		super(target, selection);
	}

	static fromJSON(json: Static<typeof IconThumbnailsRequest.jsonSchema>) {
		return new this("instanceId" in json ? json.instanceId : json, json.revision, json.selection, json.size);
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

// Only expose fixed samples and counts from the preview pack.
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
