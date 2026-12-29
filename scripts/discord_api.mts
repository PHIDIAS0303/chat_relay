// Copies the part of Discord's official API description that Chat Relay uses to test/discord/api.json. The tests check
// every request against it. To follow a newer description, change COMMIT and run `node scripts/discord_api.mts`.
import {log} from "node:console";
import {writeFile} from "node:fs/promises";

const COMMIT = "860a27080be053cf05dc1a7f810eec5e0631ef43";
const REPOSITORY = "discord/discord-api-spec";
const TARGET = new URL("../test/discord/api.json", import.meta.url);

/** Every request in discord/bot.ts, discord/access.ts and discord/emojis.ts. A request to add goes here first. */
const OPERATIONS: Record<string, readonly string[]> = {
	"/applications/@me": ["get"],
	"/applications/{application_id}/emojis": ["get", "post"],
	"/applications/{application_id}/emojis/{emoji_id}": ["patch", "delete"],
	"/applications/{application_id}/guilds/{guild_id}/commands": ["get", "post"],
	"/applications/{application_id}/guilds/{guild_id}/commands/{command_id}": ["patch", "delete"],
	"/channels/{channel_id}": ["get"],
	"/channels/{channel_id}/messages": ["post"],
	"/guilds/{guild_id}": ["get"],
	"/guilds/{guild_id}/channels": ["get"],
	"/guilds/{guild_id}/emojis": ["get", "post"],
	"/guilds/{guild_id}/emojis/{emoji_id}": ["patch", "delete"],
	"/guilds/{guild_id}/members/search": ["get"],
	"/guilds/{guild_id}/members/{user_id}": ["get"],
	"/guilds/{guild_id}/roles": ["get"],
	"/guilds/{guild_id}/threads/active": ["get"],
	"/invites/{code}": ["get"],
	"/users/@me": ["get"],
	"/users/@me/guilds": ["get"],
};

/** The fields that Chat Relay sends, for the schemas that would bring in many others. */
const FIELDS: Record<string, readonly string[]> = {
	MessageCreateRequest: ["content", "embeds", "allowed_mentions"],
	RichEmbed: ["title", "description", "color", "author", "thumbnail", "image"],
};

interface Schema {
	$ref?: string;
	properties?: Record<string, Schema>;
}
interface Operation {
	parameters?: object[];
	requestBody?: {content: Record<string, {schema: Schema}>};
}
interface Description {
	openapi: string;
	info: object;
	paths: Record<string, Record<string, Operation> & {parameters?: object[]}>;
	components: {schemas: Record<string, Schema>};
}

async function download(path: string) {
	const url = `https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/${path}`;
	const response = await fetch(url);
	if (!response.ok) { throw new Error(`${url} replied with ${response.status}`); }
	return response.text();
}

function pick<T>(all: Record<string, T>, names: readonly string[]): Record<string, T> {
	return Object.fromEntries(names.map(name => {
		if (!all[name]) { throw new Error(`Discord's description has no ${name}`); }
		return [name, all[name]];
	}));
}

const api = JSON.parse(await download("specs/openapi.json")) as Description;

const paths: Record<string, object> = {};
for (const [path, methods] of Object.entries(OPERATIONS)) {
	const {parameters = []} = pick(api.paths, [path])[path];
	const used = pick<Operation>(api.paths[path], methods);
	paths[path] = Object.fromEntries(Object.entries(used).map(([method, found]) => {
		// The JSON in the payload_json part of an upload follows the same schema as a body that is only JSON.
		const content = found.requestBody && pick(found.requestBody.content, ["application/json"]);
		return [method, {
			parameters: [...parameters, ...found.parameters ?? []], ...content && {requestBody: {content}},
		}];
	}));
}

const schemas: Record<string, Schema> = {};
/** Copy each schema that the value refers to, and those that these refer to. */
function follow(value: unknown): void {
	if (typeof value !== "object" || value === null) { return; }
	for (const [key, item] of Object.entries(value)) {
		const name = key === "$ref" && typeof item === "string" ? item.split("/").pop()! : undefined;
		if (!name) { follow(item); continue; }
		if (schemas[name]) { continue; }
		const schema = pick(api.components.schemas, [name])[name];
		schemas[name] = FIELDS[name] ? {...schema, properties: pick(schema.properties ?? {}, FIELDS[name])} : schema;
		follow(schemas[name]);
	}
}
follow(paths);

const excerpt = {
	openapi: api.openapi,
	info: api.info,
	"x-source": `https://github.com/${REPOSITORY}/blob/${COMMIT}/specs/openapi.json`,
	"x-note": "An excerpt, made by scripts/discord_api.mts. Do not edit it.",
	"x-license": (await download("LICENSE")).trim().split("\n"),
	paths,
	components: {schemas},
};
// The innermost objects and lists are written on one line each, to keep the file short.
const innermost = /[[{]\n\s*([^[\]{}]*?)\n\s*[\]}]/g;
const text = JSON.stringify(excerpt, null, "\t").replace(innermost, (found, inner: string) => (
	`${found[0]}${inner.replace(/\n\s*/g, " ")}${found.at(-1)}`
));
await writeFile(TARGET, `${text}\n`);
log(`Copied ${Object.keys(paths).length} paths and ${Object.keys(schemas).length} schemas.`);
