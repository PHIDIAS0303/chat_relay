import {Type, type Static} from "@sinclair/typebox";
import {CHECK_CHANNEL_PERMISSION, MANAGE_COMMANDS_PERMISSION} from "./permissions.js";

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

/** The roles of one server that can be chosen, in Discord's order. */
export class RoleListResult {
	constructor(
		/** False when Discord could not be asked: nothing is known, and `roles` is empty. */
		public listed: boolean,
		public roles: {id: string, name: string}[],
	) {}

	static jsonSchema = Type.Object({
		"listed": Type.Boolean(),
		"roles": Type.Array(Type.Object({"id": Type.String(), "name": Type.String()})),
	});

	static fromJSON(json: Static<typeof RoleListResult.jsonSchema>) {
		return new this(json.listed, json.roles);
	}
}

/** Asked by the dashboard: the roles of a server, to choose who may use a command. */
export class ListRolesRequest {
	declare ["constructor"]: typeof ListRolesRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = MANAGE_COMMANDS_PERMISSION;
	static Response = RoleListResult;

	constructor(public server: string) {}

	static jsonSchema = Type.Object({"server": Type.String()});

	static fromJSON(json: Static<typeof ListRolesRequest.jsonSchema>) {
		return new this(json.server);
	}
}

/** People on one Discord server, to choose who may use a command. */
export class PeopleResult {
	constructor(
		/** False when Discord could not be asked: nothing is known, and `people` is empty. */
		public listed: boolean,
		public people: {id: string, username: string, avatar: string | null}[],
	) {}

	static jsonSchema = Type.Object({
		"listed": Type.Boolean(),
		"people": Type.Array(Type.Object({
			"id": Type.String(), "username": Type.String(), "avatar": Type.Union([Type.String(), Type.Null()]),
		})),
	});

	static fromJSON(json: Static<typeof PeopleResult.jsonSchema>) {
		return new this(json.listed, json.people);
	}
}

/** Asked by the dashboard: the people whose username starts with this text, or the one with this Discord ID. */
export class FindPeopleRequest {
	declare ["constructor"]: typeof FindPeopleRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = MANAGE_COMMANDS_PERMISSION;
	static Response = PeopleResult;

	constructor(public server: string, public text: string) {}

	static jsonSchema = Type.Object({"server": Type.String(), "text": Type.String({minLength: 1, maxLength: 100})});

	static fromJSON(json: Static<typeof FindPeopleRequest.jsonSchema>) {
		return new this(json.server, json.text);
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
