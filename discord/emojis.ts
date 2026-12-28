import {
	PermissionFlagsBits, RateLimitError, REST, Routes, type APIEmoji, type APIGuild, type APIGuildMember,
} from "discord.js";
import {EMOJI_NAME} from "../index.js";
import {isDiscordId} from "../lib/channels.js";
import {networkCode} from "../lib/diagnostics.js";
import {effectivePermissions, refusalCodes} from "./access.js";
import type {RestClient} from "./bot.js";

interface EmojiClient extends RestClient {
	patch?(route: `/${string}`, options: {body: {name: string}}): Promise<unknown>;
	delete?(route: `/${string}`): Promise<unknown>;
}

export interface ApplicationEmoji {
	id: string;
	name: string;
	/** Unusable emojis still reserve their names. */
	usable?: boolean;
	/** Discord uses the same permissions for renames and removals. Server entries require explicit permission. */
	canRename?: boolean;
	/** Animated or subscription-only server emojis do not consume a standard slot. */
	separateQuota?: boolean;
}

interface ServerInventory {
	id: string;
	name: string;
	applicationId: string;
	capacity: number;
	used: number;
	canCreate: boolean;
	canRename?: boolean;
	emojis: ApplicationEmoji[];
}

export interface EmojiSession {
	readonly generation: symbol;
	readonly applicationId: string;
	list(): Promise<ApplicationEmoji[]>;
	create(name: string, png: Buffer): Promise<ApplicationEmoji>;
	rename?(id: string, name: string): Promise<ApplicationEmoji>;
	remove?(id: string): Promise<void>;
	server?: {
		inventory(id: string): Promise<ServerInventory>;
		create(id: string, name: string, png: Buffer): Promise<ApplicationEmoji>;
		rename?(serverId: string, id: string, name: string): Promise<ApplicationEmoji>;
		remove?(serverId: string, id: string): Promise<void>;
	};
}

export class EmojiRateLimit extends Error {
	constructor(readonly retryAfterMs: number) {
		super("Discord emoji rate limit");
	}
}

function requestFailure(error: unknown, message: string): never {
	if (error instanceof RateLimitError) { throw new EmojiRateLimit(error.retryAfter); }
	const reason = refusalCodes(error) || networkCode(error);
	throw new Error(reason ? `${message} (${reason})` : message);
}

function emoji(value: unknown): ApplicationEmoji {
	const entry = value as Partial<ApplicationEmoji> | null;
	if (typeof entry?.id !== "string" || !isDiscordId(entry.id) || typeof entry.name !== "string" || !entry.name) {
		throw new Error("Invalid application emoji");
	}
	return {id: entry.id, name: entry.name};
}

function inventoryEmoji(raw: APIEmoji): ApplicationEmoji {
	const entry = emoji(raw);
	if ((raw.roles !== undefined && !Array.isArray(raw.roles))
		|| [raw.animated, raw.managed, raw.available].some(flag => flag !== undefined && typeof flag !== "boolean")) {
		throw new Error("Invalid emoji flags");
	}
	if (raw.animated || raw.managed || raw.available === false || raw.roles?.length) { entry.usable = false; }
	if (raw.managed || raw.available === false) { entry.canRename = false; }
	return entry;
}

async function serverInventory(rest: RestClient, applicationId: string, id: string): Promise<ServerInventory> {
	if (!isDiscordId(id)) { throw new Error("Invalid server ID"); }
	const [guild, member, entries] = await Promise.all([
		rest.get(Routes.guild(id)) as Promise<APIGuild>,
		rest.get(Routes.guildMember(id, applicationId)) as Promise<APIGuildMember>,
		rest.get(Routes.guildEmojis(id)) as Promise<APIEmoji[]>,
	]).catch(error => requestFailure(error, "Server emoji inventory unavailable"));
	try {
		const slots = [50, 100, 150, 250][guild.premium_tier];
		if (guild.id !== id || !Number.isInteger(guild.premium_tier) || !slots || !Array.isArray(guild.features)
			|| typeof guild.name !== "string" || !guild.name || !Array.isArray(entries) || !Array.isArray(member.roles)
			|| (member.user && member.user.id !== applicationId)) {
			throw new Error("Invalid server data");
		}
		const held = new Set([id, ...member.roles]);
		if (guild.roles.some(role => held.has(role.id) && !/^\d+$/.test(role.permissions))) {
			throw new Error("Invalid role permissions");
		}
		const permissions = effectivePermissions(guild, {userId: applicationId, roleIds: member.roles}, []);
		const features: readonly string[] = guild.features;
		// Animated, integration-managed and subscription-only emoji have separate quotas.
		const subscriptions = new Set(guild.roles.filter(r => r.tags?.subscription_listing_id).map(r => r.id));
		const canCreate = Boolean(permissions & PermissionFlagsBits.CreateGuildExpressions);
		const canRename = Boolean(permissions & PermissionFlagsBits.ManageGuildExpressions);
		const standard = (e: APIEmoji) => !e.animated && !e.managed && !e.roles?.some(r => subscriptions.has(r));
		const emojis = entries.map(raw => {
			const entry = inventoryEmoji(raw);
			const own = raw.user?.id === applicationId;
			entry.canRename = entry.canRename !== false && (canRename || (own && canCreate));
			if (entry.canRename && !standard(raw)) { entry.separateQuota = true; }
			return entry;
		});
		const used = entries.filter(standard).length;
		return {
			id, name: guild.name, applicationId, emojis, used, canCreate, canRename,
			capacity: features.includes("MORE_EMOJI") ? Math.max(200, slots) : slots,
		};
	} catch {
		// Malformed role permissions can otherwise leak the response in a BigInt error.
		throw new Error("Invalid server inventory");
	}
}

async function upload(rest: RestClient, route: `/${string}`, name: string, png: Buffer, server = false) {
	try {
		const body = {name, image: `data:image/png;base64,${png.toString("base64")}`, ...(server && {roles: []})};
		const response = await rest.post(route, {body});
		if (!server) { return emoji(response); }
		const created = inventoryEmoji(response as APIEmoji);
		if (created.name !== name || created.usable === false) { throw new Error("Unexpected server emoji"); }
		return created;
	} catch (error) {
		// Do not propagate Discord request bodies or guess whether a timeout succeeded.
		return requestFailure(error, "Unconfirmed Discord emoji creation");
	}
}

type EmojiRoute = (scope: string, id: string) => `/${string}`;

function validTarget(scope: string, id: string) {
	return typeof scope === "string" && isDiscordId(scope) && typeof id === "string" && isDiscordId(id);
}

async function remove(rest: EmojiClient, route: EmojiRoute, scope: string, id: string): Promise<void> {
	if (!validTarget(scope, id)) { throw new Error("Invalid Discord emoji removal"); }
	if (!rest.delete) { throw new Error("Discord emoji removal unavailable"); }
	try {
		await rest.delete(route(scope, id));
	} catch (error) {
		requestFailure(error, "Unconfirmed Discord emoji removal");
	}
}

async function rename(rest: EmojiClient, route: EmojiRoute, scope: string, id: string, name: string) {
	if (!validTarget(scope, id) || typeof name !== "string" || !EMOJI_NAME.test(name)) {
		throw new Error("Invalid Discord emoji rename");
	}
	if (!rest.patch) { throw new Error("Discord emoji rename unavailable"); }
	try {
		const renamed = emoji(await rest.patch(route(scope, id), {body: {name}}));
		if (renamed.id !== id || renamed.name !== name) { throw new Error("Unexpected Discord emoji"); }
		return renamed;
	} catch (error) {
		return requestFailure(error, "Unconfirmed Discord emoji rename");
	}
}

/** A dedicated REST queue prevents implicit retries of ambiguous writes and delays to normal chat. */
export function applicationEmojis(applicationId: string, token: string, client?: EmojiClient): EmojiSession {
	const rest = client ?? new REST({version: "10", retries: 0, rejectOnRateLimit: () => true}).setToken(token);
	const route = Routes.applicationEmojis(applicationId);
	return {
		generation: Symbol("Discord application connection"),
		applicationId,
		async list() {
			const data = await rest.get(route).catch(error => (
				requestFailure(error, "Discord emoji inventory unavailable")
			)) as {items: APIEmoji[]};
			if (!Array.isArray(data?.items)) { throw new Error("Invalid application inventory"); }
			return data.items.map(inventoryEmoji);
		},
		create: (name, png) => upload(rest, route, name, png),
		rename: (id, name) => rename(rest, Routes.applicationEmoji, applicationId, id, name),
		remove: id => remove(rest, Routes.applicationEmoji, applicationId, id),
		server: {
			inventory: id => serverInventory(rest, applicationId, id),
			rename: (serverId, id, name) => rename(rest, Routes.guildEmoji, serverId, id, name),
			remove: (serverId, id) => remove(rest, Routes.guildEmoji, serverId, id),
			async create(id, name, png) {
				if (!isDiscordId(id)) { throw new Error("Invalid server ID"); }
				return upload(rest, Routes.guildEmojis(id), name, png, true);
			},
		},
	};
}
