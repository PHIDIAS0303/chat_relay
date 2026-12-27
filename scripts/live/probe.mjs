// Piped into the controller as the clusterio user. Only this process sees credentials,
// channel history and signed media URLs. Never forward a Discord or Clusterio error.
import assert from "node:assert/strict";
import {hash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";

// This probe also runs from stdin inside the controller, independently of the plugin build.
export const MAX_PNG_BYTES = 512 * 1024;
export const MAX_SIDE = 2048;

export function checkChannel(target, guild, channel) {
	assert(guild.id === target.guild && guild.name === "Chat Relay E2E"
		&& channel.guild_id === guild.id && channel.id === target.channel
		&& channel.type === 0 && channel.name === "visual-review", "Wrong CRE destination");
}

export function canPostCard(permissions, bits) {
	const required = bits.ViewChannel | bits.SendMessages | bits.EmbedLinks | bits.AttachFiles
		| bits.ReadMessageHistory;
	return (permissions & required) === required;
}

// A missing emoji in a different pack could be recreated under the same digest,
// inheriting its links. Only the fingerprint of the validated server registry leaves the controller.
export function registryFingerprint(data, emojis) {
	const live = new Map(emojis.map(entry => [entry.id, entry]));
	for (const icon of data.icons) {
		const entry = live.get(icon.emojiId);
		if (!entry || entry.name !== icon.name || entry.available === false) { return null; }
	}
	return hash("sha256", JSON.stringify(data));
}

export function findSample(messages, {channel, bot, run, size}) {
	const matches = messages.filter(m => m.author?.id === bot && m.channel_id === channel
		&& m.content?.endsWith(`CRE-${run} -test`));
	assert(matches.length < 2, "More than one sample");
	const sample = matches[0];
	if (!sample) { return null; }
	assert(sample.content.includes("Mining productivity at level 6") && /^\d{17,20}$/.test(sample.id));
	const card = sample.embeds.find(embed => embed.title === "Research Complete");
	// Only pending receipts created before main images were introduced lack a size.
	const image = size === undefined ? card?.thumbnail : card?.image;
	assert(image?.url && image.width === (size ?? 128) && image.height === image.width);
	const url = new URL(image.url);
	const parts = url.pathname.split("/");
	assert(url.origin === "https://cdn.discordapp.com" && !url.username && !url.password
		&& parts.length === 5 && parts[1] === "attachments" && parts[2] === channel
		&& /^\d{17,20}$/.test(parts[3]) && parts[4] === "research.png");
	return {id: sample.id, url};
}

export function checkImage(bytes, expected, root, size) {
	assert(bytes.length <= MAX_PNG_BYTES && bytes.length >= 33 && bytes.readBigUInt64BE() === 0x89504e470d0a1a0an);
	const width = bytes.readUInt32BE(16);
	assert(bytes.toString("latin1", 12, 16) === "IHDR" && width > 0 && width <= MAX_SIDE
		&& bytes.readUInt32BE(20) === width && (size === undefined || size === width));
	const {PNG} = createRequire(root ? `${root}/package.json` : import.meta.url)("pngjs");
	const {data} = PNG.sync.read(bytes);
	assert(data.some((value, i) => i % 4 === 3 && value > 0), "Research artwork is transparent");
	const digest = hash("sha256", bytes);
	if (expected) { assert(digest === expected, "Discord artwork differs from the catalog"); }
	return digest;
}

export async function checkRoute(route, target, inspect) {
	assert(route && !route.both && (route.maintenance ?? route.chat) === target.channel);
	// sendTestNotification also validates the regular channel behind a maintenance route.
	if (!route.chat) {
		assert(route.server === target.guild);
	} else if (route.maintenance) {
		const access = await inspect(route.chat);
		assert(access.verdict === "ok" && access.place?.guildId === target.guild);
	}
}

// Only a failure before dispatch proves that no post was attempted. After that,
// preserve the receipt even if a timeout looks like a local validation failure.
export async function guardedSend(operation) {
	let dispatched = false;
	try {
		return await operation((ctl, request) => {
			dispatched = true;
			return ctl.send(request);
		});
	} catch (err) {
		if (dispatched) { throw err; }
		return {skipped: true};
	}
}

async function research(target, root, send, verify) {
	// Use the same control request and the same saved routing checks as the dashboard.
	const {initialize, Ctl} = await import("@clusterio/ctl");
	const lib = await import("@clusterio/lib");
	const {ctlConfig: config} = await initialize([
		"--config", "/clusterio/tokens/config-control.json", "--log-level", "error", "chat-relay", "icons", "packs",
	], undefined, true);
	const version = JSON.parse(await readFile("./node_modules/@clusterio/ctl/package.json", "utf8")).version;
	class Connector extends lib.WebSocketClientConnector {
		register() {
			this.sendHandshake(new lib.MessageRegisterControl(
				new lib.RegisterControlData(config.get("ctl.controller_token"), version),
			));
		}
	}
	const conn = new Connector(config.get("ctl.controller_url"), config.get("ctl.max_reconnect_delay"));
	const ctl = new Ctl(conn, config);
	const load = name => import(`${root}/dist/node/lib/${name}.js`);
	const {LayeredTestRequest} = await load("notices");
	const {sampleRoute} = await load("samples");
	const {ImageExportRequest} = await load("iconMessages");
	const {CheckChannelRequest} = await load("lookupMessages");
	const {INSTANCE_CHANNEL, INSTANCE_MAINTENANCE} = await load("settings");
	await conn.connect();
	try {
		const controller = await ctl.send(new lib.ControllerConfigGetRequest());
		const game = await ctl.send(new lib.InstanceConfigGetRequest(target.instance));
		const pack = controller["controller.default_mod_pack_id"];
		assert(pack === target.pack && (game["factorio.mod_pack_id"] ?? pack) === pack);
		const route = sampleRoute("RESEARCH", field => controller[field], {
			id: target.instance, name: game["instance.name"], running: true,
			channel: game[INSTANCE_CHANNEL], maintenance: game[INSTANCE_MAINTENANCE],
		});
		await checkRoute(route, target, id => ctl.send(new CheckChannelRequest(id)));
		const {researchIcon} = await ctl.send(new ImageExportRequest());
		const png = Buffer.from(researchIcon, "base64");
		const artwork = checkImage(png, target.artwork, root, target.size);
		const size = png.readUInt32BE(16);
		if (send) {
			if (!await verify()) { return {canPost: false}; }
			await send(ctl, new LayeredTestRequest(
				"RESEARCH", target.instance, route.chat, route.maintenance, target.guild,
				`[{instance_name}] {content} · CRE-${target.run}`,
			));
		}
		return {artwork, size};
	} finally {
		await ctl.shutdown();
	}
}

async function probe(action, root, target, send) {
	assert(["/clusterio/plugins/chat_relay", "/clusterio/external_plugins/chat_relay"].includes(root));
	const {REST, Routes, PermissionFlagsBits} = createRequire(`${root}/package.json`)("discord.js");
	const config = JSON.parse(await readFile("/clusterio/data/config-controller.json", "utf8"));
	const rest = new REST({retries: 0, timeout: 12000}).setToken(config["chat_relay.discord_bot_token"]);
	const {guild, channel, bot, name} = target;
	const verify = async () => {
		assert((await rest.get(Routes.user("@me"))).id === bot);
		const server = await rest.get(Routes.guild(guild));
		const room = await rest.get(Routes.channel(channel));
		checkChannel(target, server, room);
		// Reading an earlier post or checking inventory must still work after a permission change.
		if (action !== "check" && action !== "send") { return true; }
		const member = await rest.get(Routes.guildMember(guild, bot));
		const {effectivePermissions} = await import(`${root}/dist/node/discord/access.js`);
		const permissions = effectivePermissions(server, {userId: bot, roleIds: member.roles},
			room.permission_overwrites ?? []);
		return canPostCard(permissions, PermissionFlagsBits);
	};
	if (!await verify()) { return {canPost: false}; }
	const history = limit => rest.get(Routes.channelMessages(channel), {query: new URLSearchParams({limit})});
	if (action === "check" || action === "send") {
		await history("1");
		return research(target, root, send, verify);
	}
	if (action === "sample") {
		const message = findSample(await history("50"), target);
		if (!message) { return {pending: true}; }
		const image = await fetch(message.url, {redirect: "error", signal: AbortSignal.timeout(10000)});
		const length = Number(image.headers.get("content-length"));
		assert(image.ok && length > 0 && length <= MAX_PNG_BYTES);
		const bytes = Buffer.from(await image.arrayBuffer());
		assert(bytes.length === length);
		const artwork = checkImage(bytes, target.artwork, root, target.size ?? 128);
		return {message: message.id, artwork, png: bytes.toString("base64")};
	}
	assert(action === "inventory");
	const commands = await rest.get(Routes.applicationGuildCommands(bot, guild));
	const emojis = await rest.get(Routes.guildEmojis(guild));
	const {IconRegistry} = await import(`${root}/dist/node/lib/iconRegistry.js`);
	const registry = await new IconRegistry(config["controller.database_directory"], bot, guild).read();
	const test = commands.filter(c => c.name === name);
	assert(test.length <= 1);
	const current = test[0];
	const stamp = parts => hash("sha256", JSON.stringify(parts));
	return {
		registry: registryFingerprint(registry, emojis),
		commands: commands.map(c => [c.id, stamp([c.name, c.version])]).sort(),
		command: current && {
			id: current.id, version: current.version,
			matches: current.type === 1 && current.guild_id === guild && current.application_id === bot
				&& current.default_member_permissions === "0" && !current.options?.length
				&& current.description === target.description,
		},
		emojis: emojis.map(e => [e.id, stamp([e.name, e.animated, e.managed, e.roles]), e.user?.id === bot]).sort(),
	};
}

if (import.meta.main) {
	const [action, root, data] = process.argv.slice(2);
	const timer = setTimeout(() => process.exit(1), 60000);
	try {
		const target = JSON.parse(data);
		const result = action === "send" ? await guardedSend(send => probe(action, root, target, send))
			: await probe(action, root, target);
		process.stdout.write(JSON.stringify(result));
	} catch {
		process.exitCode = 1;
	} finally {
		clearTimeout(timer);
	}
}
