import type {IUser} from "@clusterio/lib";
import {Type, type Static} from "@sinclair/typebox";
import {CommandName, CommandSchema, type DiscordCommand} from "./discordCommands.js";
import {MANAGE_COMMANDS_PERMISSION} from "./permissions.js";

const Saved = Type.Union([CommandSchema, Type.Null()]);
const Replacement = Type.Object({
	session: Type.String(), taken: Type.String(), identity: Type.Optional(Type.String({maxLength: 64})),
});
const Replace = Type.Union([Type.Literal(false), Replacement]);
export type Replace = Static<typeof Replace>;
const SaveOutcomeSchema = Type.Union([
	/** The saved command changed. A note warns when restoring its Discord listing was uncertain. */
	Type.Object({saved: Type.Literal(false), stored: Saved, note: Type.Optional(Type.String())}),
	/** The note is for the admin, when Discord could not follow. */
	Type.Object({saved: Type.Literal(true), note: Type.Union([Type.String(), Type.Null()])}),
	/** A Discord listing that needs confirmation before replacement. Its origin is unknown. */
	Type.Object({saved: Type.Literal(false), ...Replacement.properties}),
]);
export type SaveOutcome = Static<typeof SaveOutcomeSchema>;

/** The dashboard asks for every command, by name. */
export class DiscordCommandsRequest {
	declare ["constructor"]: typeof DiscordCommandsRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = MANAGE_COMMANDS_PERMISSION;

	static Response = {
		jsonSchema: Type.Record(Type.String(), CommandSchema),
		fromJSON: (commands: Record<string, DiscordCommand>) => commands,
	};
}

const CommandReview = Type.Object({
	session: Type.Union([Type.String(), Type.Null()]), applicationId: Type.Union([Type.String(), Type.Null()]),
	stored: Saved, count: Type.Integer({minimum: 0}),
});

/** CLI invocations are separate connections. Compare the chosen command and bot across them. */
export class DiscordCommandReviewRequest {
	declare ["constructor"]: typeof DiscordCommandReviewRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = MANAGE_COMMANDS_PERMISSION;
	constructor(public name: string) {}
	static jsonSchema = Type.Object({name: CommandName});
	static fromJSON(json: {name: string}) { return new this(json.name); }
	static Response = {
		jsonSchema: CommandReview,
		fromJSON: (review: Static<typeof CommandReview>) => review,
	};
}

/**
 * Save or delete one command. Whoever saves one decides what a game runs, so it takes the permission to do that
 * directly. The setting itself cannot be written with Clusterio's own requests, which would only check for the
 * permission to change settings.
 */
export class SaveDiscordCommandRequest {
	declare ["constructor"]: typeof SaveDiscordCommandRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission(user: IUser) {
		user.checkPermission(MANAGE_COMMANDS_PERMISSION);
		user.checkPermission("core.instance.send_rcon");
	}

	constructor(
		public name: string,
		/** Null deletes the command. */
		public command: DiscordCommand | null,
		/** The last version reviewed by the admin, or null when the name should be free. */
		public expected: DiscordCommand | null,
		/** The bot session and registration the admin agreed to replace, or false for the initial check. */
		public replace: Replace,
		public reviewedSession?: string,
	) {}

	static jsonSchema = Type.Object({
		name: CommandName, command: Saved, expected: Saved, replace: Replace,
		reviewedSession: Type.Optional(Type.String()),
	});

	static fromJSON(json: Static<typeof SaveDiscordCommandRequest.jsonSchema>) {
		return new this(json.name, json.command, json.expected, json.replace, json.reviewedSession);
	}

	static Response = {jsonSchema: SaveOutcomeSchema, fromJSON: (outcome: SaveOutcome) => outcome};
}

/** The controller has a game run one line, after it has checked who asked. Answers with the reply. */
export class RunCommandRequest {
	declare ["constructor"]: typeof RunCommandRequest;
	static type = "request" as const;
	static src = "controller" as const;
	static dst = "instance" as const;
	static plugin = "chat_relay" as const;

	constructor(public line: string) {}

	static jsonSchema = Type.Object({line: Type.String()});

	static fromJSON(json: Static<typeof RunCommandRequest.jsonSchema>) {
		return new this(json.line);
	}

	static Response = {jsonSchema: Type.String(), fromJSON: (reply: string) => reply};
}
