import {mkdir, readFile, writeFile} from "node:fs/promises";
import {homedir} from "node:os";
import {join} from "node:path";
import {ChannelType, REST, Routes} from "discord.js";
import {readPack} from "./pack.mjs";

const destination = /^https:\/\/discord\.com\/channels\/(\d{17,20})\/(\d{17,20})$/;
const messageId = /^\d{17,20}$/;

async function verifyDestination(rest, guildId, channelId) {
	let guild;
	let channel;
	try {
		guild = await rest.get(Routes.guild(guildId));
		channel = await rest.get(Routes.channel(channelId));
	} catch {
		throw new Error("Could not verify the destination. Check the CRE bot and its channel access.");
	}
	if (guild?.id !== guildId || guild.name !== "Chat Relay E2E" || channel?.guild_id !== guildId
		|| channel.id !== channelId || channel.type !== ChannelType.GuildText || channel.name !== "change-log") {
		throw new Error("Refusing to post outside Chat Relay E2E → #change-log.");
	}
}

// Claim the post before sending. A crash or lost response leaves a pending receipt,
// so even a second checkout cannot blindly repeat a possibly successful upload.
async function claim(file) {
	try {
		await writeFile(file, "pending", {flag: "wx"});
		return undefined;
	} catch (err) {
		if (err.code !== "EEXIST") { throw err; }
		const id = (await readFile(file, "utf8")).trim();
		if (messageId.test(id)) { return id; }
		throw new Error(`Unconfirmed upload. Check #change-log before resolving receipt ${file}`);
	}
}

export async function publish(args, {
	root = "dist/acceptance",
	receipts = join(homedir(), ".chat-relay", "acceptance"),
	env = process.env,
	connect = token => new REST({version: "10", retries: 0}).setToken(token),
	log = line => process.stdout.write(`${line}\n`),
} = {}) {
	if (args.length !== 2 || args[0] !== "--approve") {
		throw new Error("Open the checklist from pnpm run acceptance and use the command shown after review.");
	}
	const pack = await readPack(root, args[1]);
	const url = env.CHAT_RELAY_CRE_CHANNEL;
	const match = destination.exec(url);
	if (!match || !env.CHAT_RELAY_CRE_BOT_TOKEN?.trim()) {
		throw new Error("Set CHAT_RELAY_CRE_CHANNEL (#change-log link) and CHAT_RELAY_CRE_BOT_TOKEN.");
	}
	const [, guildId, channelId] = match;
	const rest = connect(env.CHAT_RELAY_CRE_BOT_TOKEN);
	const folder = join(receipts, channelId);
	await mkdir(folder, {recursive: true});
	for (const {id, title, content, files} of pack.groups) {
		await verifyDestination(rest, guildId, channelId);
		const file = join(folder, `${id}.txt`);
		const previous = await claim(file);
		if (previous) {
			log(`Already shared · ${title} · ${url}/${previous}`);
			continue;
		}
		let sent;
		try {
			sent = await rest.post(Routes.channelMessages(channelId), {
				files: files.map(({data, name}) => ({data, name, contentType: "image/png"})),
				body: {
					content, allowed_mentions: {parse: []}, nonce: id, enforce_nonce: true,
					attachments: files.map(({name, description}, index) => ({id: index, filename: name, description})),
				},
			});
		} catch {
			// REST exceptions may contain request details. Never pass them through to the CLI.
			throw new Error(`Upload unconfirmed for ${title}. Check #change-log and receipt ${file}`);
		}
		if (!messageId.test(sent?.id) || sent.channel_id !== channelId || sent.content !== content
			|| sent.attachments?.length !== files.length
			|| !files.every(f => sent.attachments.some(a => a.filename === f.name && a.size === f.data.length))) {
			throw new Error(`Unexpected Discord response for ${title}. Check #change-log and receipt ${file}`);
		}
		await writeFile(file, sent.id);
		log(`Shared · ${title} · ${url}/${sent.id}`);
	}
}

if (import.meta.main) {
	try {
		await publish(process.argv.slice(2));
	} catch (err) {
		process.stderr.write(`${err.message}\n`);
		process.exitCode = 1;
	}
}
