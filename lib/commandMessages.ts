import type {IUser} from "@clusterio/lib";
import {Type, type Static} from "@sinclair/typebox";
import {CommandSchema, type DiscordCommand} from "./discordCommands.js";
import {MANAGE_COMMANDS_PERMISSION} from "./permissions.js";

const Saved = Type.Union([CommandSchema, Type.Null()]);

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
		/** The command as it was when the edit began, or null for a new one. */
		public expected: DiscordCommand | null,
	) {}

	static jsonSchema = Type.Object({name: Type.String(), command: Saved, expected: Saved});

	static fromJSON(json: Static<typeof SaveDiscordCommandRequest.jsonSchema>) {
		return new this(json.name, json.command, json.expected);
	}

	/** A note for the admin when it is saved but Discord could not follow. */
	static Response = {
		jsonSchema: Type.Union([Type.String(), Type.Null()]), fromJSON: (note: string | null) => note,
	};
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
