import {Ajv2020, type AnySchemaObject, type ErrorObject, type ValidateFunction} from "ajv/dist/2020.js";
import api from "./api.json" with {type: "json"};

// Checks a request against Discord's official API description. scripts/discord_api.mts makes api.json, which has only
// the requests that Chat Relay sends.
//
// A request does not prove token validity or file permissions. We only send files with text or embeds,
// so this check deliberately refuses a message that has only a file.

interface Operation {
	parameters: {name: string, in: string, schema: AnySchemaObject, required?: boolean}[];
	requestBody?: {content: {"application/json": {schema: AnySchemaObject}}};
}
type Schemas = Record<string, AnySchemaObject>;

const schemas: Schemas = structuredClone(api.components.schemas);

// Where the description is looser than Discord's documentation, the documentation wins. It is a preview.
// https://discord.com/developers/docs/resources/message#create-message
const displayText = {type: "string", minLength: 1, pattern: "\\S"};
Object.assign(schemas["MessageCreateRequest"], {
	// The description allows 4000 characters.
	properties: {...schemas["MessageCreateRequest"]["properties"], content: {type: "string", maxLength: 2000}},
	// The description allows a message without anything in it.
	anyOf: [
		{required: ["content"], properties: {content: displayText}},
		{required: ["embeds"], properties: {embeds: {type: "array", minItems: 1}}},
	],
});
// Images need URLs and authors need names to stand in for a message.
schemas["RichEmbed"]["anyOf"] = ["title", "description", "author", "thumbnail", "image"].map(name => ({
	required: [name],
	properties: {[name]: name === "title" || name === "description" ? displayText : {type: "object"}},
}));
for (const [type, field] of [["RichEmbedAuthor", "name"], ["RichEmbedThumbnail", "url"], ["RichEmbedImage", "url"]]) {
	schemas[type]["required"] = [field];
	Object.assign(schemas[type]["properties"][field], displayText);
}
// The preview uses an integer. Discord documents a decimal string for the permissions on a command.
// https://docs.discord.com/developers/interactions/application-commands#specifying-permissions
for (const request of ["ApplicationCommandCreateRequest", "ApplicationCommandPatchRequestPartial"]) {
	schemas[request]["properties"]["default_member_permissions"] = {
		type: ["string", "null"], pattern: "^[0-9]+$",
	};
}
// https://discord.com/developers/docs/resources/emoji#emoji-object-emoji-formats. The description allows any text.
const digit = "[A-Za-z0-9+/]";
const IMAGE_DATA = {
	type: "string",
	pattern: "^data:image/(jpeg|png|gif|webp|avif);base64," +
		`(?:${digit}{4})*(?:${digit}{4}|${digit}{3}=|${digit}{2}==)$`,
};

/** Discord ignores a field that it does not know, so nobody would notice a wrong name. Here it is an error. */
function close(value: unknown): void {
	if (typeof value !== "object" || value === null) { return; }
	const schema: AnySchemaObject = value;
	const {type, properties} = schema;
	if (type === "object" && properties) {
		schema["additionalProperties"] = false;
		if (properties["image"]?.contentEncoding === "base64") { properties["image"] = IMAGE_DATA; }
	}
	for (const item of Object.values(value)) { close(item); }
}

const paths = structuredClone(api.paths) as Record<string, Record<string, Operation>>;
close(schemas);
close(paths);

const bodies = new Ajv2020({strict: false, validateFormats: false});
// An address holds only text, so that a number in it is text too.
const addresses = new Ajv2020({strict: false, validateFormats: false, coerceTypes: true});
/** The schemas of the description name each other from its root. */
const compile = (ajv: Ajv2020, schema: AnySchemaObject) => ajv.compile({...schema, components: {schemas}});

const compileAddress = (parameters: Operation["parameters"]) => compile(addresses, {
	type: "object", additionalProperties: false,
	properties: Object.fromEntries(parameters.map(({name, schema}) => [name, schema])),
	required: parameters.filter(({required}) => required).map(({name}) => name),
});

const operations = Object.entries(paths).flatMap(([path, methods]) => (
	Object.entries(methods).map(([method, {parameters, requestBody}]) => ({
		method: method.toUpperCase(), template: path,
		path: new RegExp(`^${path.replace(/\{(\w+)\}/g, "(?<$1>[^/]+)")}$`),
		ids: compileAddress(parameters.filter(parameter => parameter.in === "path")),
		query: compileAddress(parameters.filter(parameter => parameter.in !== "path")),
		body: requestBody && compile(bodies, requestBody.content["application/json"].schema),
	}))
));

// Ajv parameters and the keys inside localization maps come from the request.
const fieldOf = (path: string) => path.replace(/(\/(?:name|description)_localizations)\/[^]*/u, "$1") || "it";
const explain = (errors: ErrorObject[] | null | undefined) => (errors ?? []).map(({instancePath, message}) => (
	`${fieldOf(instancePath)} ${message}`
)).join(", ");
const problemsOf = (check: ValidateFunction, value: unknown, what: string) => (
	check(value) ? [] : [`${what}: ${explain(check.errors)}`]
);

/** Report the route template, never an actual invite or an unrecognized URL. */
export function checkRequest(method: string, address: URL, body: unknown) {
	const path = decodeURIComponent(address.pathname);
	for (const operation of operations) {
		const found = operation.method === method && operation.path.exec(path);
		if (!found) { continue; }
		const names = [...address.searchParams.keys()];
		const problems = [
			...problemsOf(operation.ids, {...found.groups}, "The path is wrong"),
			...problemsOf(operation.query, Object.fromEntries(address.searchParams), "The query is wrong"),
		];
		if (new Set(names).size < names.length) { problems.push("The query has the same parameter twice"); }
		if (operation.body) {
			problems.push(...problemsOf(operation.body, body, "The body is wrong"));
		} else if (body !== undefined) { problems.push("This request has no body"); }
		return {template: operation.template, problems};
	}
	return {template: "unknown route", problems: ["Discord's API description has no such request"]};
}
