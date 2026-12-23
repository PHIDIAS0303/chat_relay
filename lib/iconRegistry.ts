import {readdir, readFile} from "node:fs/promises";
import {join} from "node:path";
import {atomicOverwriteFile} from "@clusterio/lib";
import {Type, type Static} from "@sinclair/typebox";
import {Check as matches} from "@sinclair/typebox/value";
import {isDiscordId} from "./channels.js";
import {IconRefSchema} from "../index.js";

const digest = Type.String({pattern: "^[a-f0-9]{64}$"});
const discordId = Type.String({pattern: "^[0-9]{17,19}$"});
const storedName = Type.String({pattern: "^[a-z0-9_]{2,32}$"});
export type IconRef = Static<typeof IconRefSchema>;

const schema = Type.Object({
	version: Type.Literal(1),
	applicationId: discordId,
	serverId: Type.Optional(discordId),
	// A null ID records a create intent whose result is still unknown.
	icons: Type.Array(Type.Object({
		digest, emojiId: Type.Union([discordId, Type.Null()]),
		// Legacy app records omit the name and use the image digest. Never infer a new name at lookup.
		// See docs/compatibility.md.
		name: Type.Optional(storedName),
		pendingName: Type.Optional(storedName),
		migrated: Type.Optional(Type.Literal(true)),
	}, {additionalProperties: false})),
	bindings: Type.Array(Type.Object({
		packId: Type.Integer(), ...IconRefSchema.properties, digest, revision: Type.String({minLength: 1}),
	}, {additionalProperties: false})),
}, {additionalProperties: false});

export type Registry = Static<typeof schema>;

export function bindingKey(packId: number, ref: IconRef) {
	return JSON.stringify([packId, ref.category, ref.id, ref.quality]);
}

export function validateRef(ref: IconRef) {
	if (!matches(IconRefSchema, ref) || ref.category === "quality"
		|| (ref.quality && (ref.category !== "item" || ref.quality === "normal"))) {
		throw new Error("Invalid icon reference");
	}
}

function validate(data: unknown, applicationId: string, serverId?: string): asserts data is Registry {
	if (!matches(schema, data) || data.applicationId !== applicationId || data.serverId !== serverId) {
		throw new Error("Invalid icon registry or destination");
	}
	const hashes = new Set(data.icons.map(icon => icon.digest));
	const ids = data.icons.flatMap(icon => (icon.emojiId === null ? [] : [icon.emojiId]));
	const keys = new Set(data.bindings.map(ref => bindingKey(ref.packId, ref)));
	const invalidName = data.icons.some(({name, pendingName, migrated, emojiId}) => (
		serverId ? !name || migrated || pendingName : (migrated && !name) || (pendingName && !emojiId)
	));
	if (hashes.size !== data.icons.length || new Set(ids).size !== ids.length || keys.size !== data.bindings.length
		|| invalidName || data.bindings.some(ref => !hashes.has(ref.digest))) {
		throw new Error("Inconsistent icon registry");
	}
}

/** One controller owns the database. Corrupt or incompatible state must never be silently reset. */
export class IconRegistry {
	private readonly file: string;

	constructor(directory: string, private readonly applicationId: string, private readonly serverId?: string) {
		if (!isDiscordId(applicationId)) { throw new Error("Invalid application ID"); }
		if (serverId !== undefined && !isDiscordId(serverId)) { throw new Error("Invalid server ID"); }
		const suffix = serverId ? `-${serverId}` : "";
		this.file = join(directory, `chat-relay-icons-${applicationId}${suffix}.json`);
	}

	static async servers(directory: string, applicationId: string) {
		const ids: string[] = [];
		const files = await readdir(directory, {withFileTypes: true});
		for (const file of files) {
			const match = /^chat-relay-icons-(\d{17,19})-(\d{17,19})\.json$/.exec(file.name);
			if (file.isFile() && match?.[1] === applicationId) { ids.push(match[2]); }
		}
		return ids.sort();
	}

	async read(): Promise<Registry> {
		let json: string;
		try {
			json = await readFile(this.file, "utf8");
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") { throw err; }
			return {version: 1, applicationId: this.applicationId, serverId: this.serverId, icons: [], bindings: []};
		}
		let data: unknown;
		try {
			data = JSON.parse(json);
		} catch {
			throw new Error("Unreadable icon registry");
		}
		validate(data, this.applicationId, this.serverId);
		return data;
	}

	async write(data: Registry) {
		validate(data, this.applicationId, this.serverId);
		await atomicOverwriteFile(this.file, JSON.stringify(data), {mode: 0o600});
	}
}
