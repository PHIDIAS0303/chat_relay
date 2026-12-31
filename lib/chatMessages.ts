import {Type, type Static, type TProperties, type TSchema} from "@sinclair/typebox";
import {definitions} from "./events/definitions.js";
import type {ControllerValues} from "./events/builtin.js";

// `sanitiseForFactorio` is run by the instance, the process that calls game.print: whatever
// publishes a line from Discord, it is cleaned where it is printed.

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
	// Far more than can be shown is enough. Taking out nested tags gets slow in a very long text.
	let clean = text.slice(0, limit * 4)
		.replace(/[\uD800-\uDBFF]$/, "")
		.replace(/\s+/g, " ")
		.replace(/\p{Cc}/gu, "");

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

type InstanceDefinition = Extract<typeof definitions[number], {wire: object}>;
const instanceEvents = definitions.filter((event): event is InstanceDefinition => "wire" in event);
const ChatKindSchema = Type.Union(instanceEvents.map(event => Type.Literal(event.id)));
export type ChatKind = Static<typeof ChatKindSchema>;

// Hosts up to 2.2 also send their own `icon`. Accept and ignore it so a host that updates later
// than the controller keeps its announcements. Only the controller selects artwork.
const AchievementSchema = Type.Object({
	id: Type.Optional(Type.String({minLength: 1, maxLength: 200})),
	title: Type.String({minLength: 1, maxLength: 200}),
	description: Type.Optional(Type.String({maxLength: 1000})),
});
export type Achievement = Static<typeof AchievementSchema>;

// The controller adds catalog artwork after it receives the instance event.
export type NotificationCard = (Achievement & {icon?: string}) | {researchIcon: string} | {mapJpeg: Uint8Array};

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

// ChatEvent has one flat, optional values object across all kinds. Shared fields must reuse their
// schema so a new registration cannot silently replace an existing field's validation.
type UnionToIntersection<U> = (
	U extends unknown ? (fields: U) => void : never
) extends (fields: infer P extends TProperties) => void ? P : never;

export function instanceValues<E extends {wire: TProperties}>(events: readonly E[]) {
	const fields = new Map<string, TSchema>();
	for (const {wire} of events) {
		for (const [key, schema] of Object.entries(wire)) {
			if (fields.has(key) && fields.get(key) !== schema) { throw new Error(`Conflicting wire field: ${key}`); }
			fields.set(key, schema);
		}
	}
	return Type.Partial(Type.Object(Object.fromEntries(fields) as UnionToIntersection<E["wire"]>));
}
const ValuesSchema = instanceValues(instanceEvents);

/** What an event is about, beside its sentence. An older host does not send it. See docs/compatibility.md. */
export type EventValues = Static<typeof ValuesSchema> & ControllerValues;

// Keep the original actor separate from the display name and formatted Discord text.
// Older hosts do not send it. See docs/compatibility.md.
const ActorSchema = Type.Object({
	id: Type.String({minLength: 1, maxLength: 64}),
	name: Type.String({minLength: 1, maxLength: 200}),
	delayed: Type.Boolean(),
	reasonCode: Type.Optional(Type.String({maxLength: 64})),
});
export type Actor = Static<typeof ActorSchema>;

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
		public values?: EventValues,
		public actor?: Actor,
	) {}

	static jsonSchema = Type.Object({
		"instance_name": Type.String(),
		"datetime": Type.String(),
		"message": Type.String(),
		"kind": Type.Optional(ChatKindSchema),
		"achievement": Type.Optional(AchievementSchema),
		"technology": Type.Optional(Type.String({minLength: 1, maxLength: 200})),
		"atlasWorld": Type.Optional(Type.String({maxLength: 36})),
		"actor": Type.Optional(ActorSchema),
		"values": Type.Optional(ValuesSchema),
	});

	static fromJSON(json: Static<typeof ChatEvent.jsonSchema>) {
		return new this(
			json.instance_name, json.datetime, json.message, json.kind,
			json.achievement, json.technology, json.atlasWorld, json.values, json.actor,
		);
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
