import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {atomicOverwriteFile} from "@clusterio/lib";
import {Type, type Static} from "@sinclair/typebox";
import {Check as matches} from "@sinclair/typebox/value";
import {isDiscordId} from "./channels.js";
import {IconRefSchema} from "../index.js";

const digest = Type.String({pattern: "^[a-f0-9]{64}$"});
const discordId = Type.String({pattern: "^[0-9]{17,19}$"});
export type IconRef = Static<typeof IconRefSchema>;

const schema = Type.Object({
	version: Type.Literal(1),
	applicationId: discordId,
	// A null ID records a create intent whose result is still unknown.
	icons: Type.Array(Type.Object({
		digest, emojiId: Type.Union([discordId, Type.Null()]),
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

function validate(data: unknown, applicationId: string): asserts data is Registry {
	if (!matches(schema, data) || data.applicationId !== applicationId) {
		throw new Error("Invalid icon registry or application");
	}
	const hashes = new Set(data.icons.map(icon => icon.digest));
	const ids = data.icons.flatMap(icon => (icon.emojiId === null ? [] : [icon.emojiId]));
	const keys = new Set(data.bindings.map(ref => bindingKey(ref.packId, ref)));
	if (hashes.size !== data.icons.length || new Set(ids).size !== ids.length || keys.size !== data.bindings.length
		|| data.bindings.some(ref => !hashes.has(ref.digest))) {
		throw new Error("Inconsistent icon registry");
	}
}

/** One controller owns the database. Corrupt or incompatible state must never be silently reset. */
export class IconRegistry {
	private readonly file: string;

	constructor(directory: string, private readonly applicationId: string) {
		if (!isDiscordId(applicationId)) { throw new Error("Invalid application ID"); }
		this.file = join(directory, `chat-relay-icons-${applicationId}.json`);
	}

	async read(): Promise<Registry> {
		let json: string;
		try {
			json = await readFile(this.file, "utf8");
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") { throw err; }
			return {version: 1, applicationId: this.applicationId, icons: [], bindings: []};
		}
		let data: unknown;
		try {
			data = JSON.parse(json);
		} catch {
			throw new Error("Unreadable icon registry");
		}
		validate(data, this.applicationId);
		return data;
	}

	async write(data: Registry) {
		validate(data, this.applicationId);
		await atomicOverwriteFile(this.file, JSON.stringify(data), {mode: 0o600});
	}
}
