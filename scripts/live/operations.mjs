// Only the supported Chat Relay CLI mutates commands and emojis. The independent
// Discord readback checks identities, including the registration version, before cleanup.
import assert from "node:assert/strict";
import {hash} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
import {isDeepStrictEqual as same} from "node:util";
import {MAX_SIDE} from "./probe.mjs";

const digest = value => hash("sha256", JSON.stringify(value));
const id = value => typeof value === "string" && /^\d{17,20}$/.test(value);
const check = (value, why) => assert(value, why);
const server = t => ["--pack", t.pack, "--server", t.guild];
const edit = t => [...server(t), "--application", t.bot];
const read = (ctl, t) => ctl(["icons", "list", ...server(t)]);
const commands = ctl => ctl(["commands", "list"]);
const item = t => `item:${t.item}`;
const savedCommand = t => ({
	// Older recovery receipts must still match exactly the definition their run created.
	...t.disabledCommand ? {enabled: false, allowDiscordAdmins: false} : {enabled: true},
	guild: t.guild, description: t.description, run: "/players online",
	servers: [t.instance], allServers: false, parameters: [], roles: [], people: [],
});

function checkPack(report, t) {
	check(report.packId === t.pack && report.server?.id === t.guild && report.server.name === "Chat Relay E2E"
		&& report.applicationId === t.bot && report.revision && report.revision === t.revision
		&& Number.isInteger(report.used) && report.pending === 0, "Wrong pack, bot, server or pending uploads");
}

// Keep only fingerprints of existing definitions and links in the local receipt.
function baseline(report, saved, discord) {
	const byKey = ([a], [b]) => a.localeCompare(b);
	return {
		used: report.used,
		registry: discord.registry,
		links: digest(report.rows.map(r => [r.selector, r.emojiId, r.emojiName, r.removal?.fingerprint]).sort(byKey)),
		saved: digest(Object.entries(saved).sort(byKey)),
		commands: discord.commands, emojis: discord.emojis,
	};
}

function available(report, t) {
	const selected = report.rows.filter(r => r.selector === item(t));
	const [row] = selected;
	check(report.remaining > 0 && report.server.canCreate, "No free server slot or Create Expressions permission");
	check(selected.length === 1 && row.state === "new" && !row.conflict && !row.emojiId && !row.reusable && row.addable
		&& Number.isInteger(row.imageGroup) && report.rows.filter(r => r.imageGroup === row.imageGroup).length === 1,
	"Select one new, unshared item in this pack");
}

export const CARD_ACCESS = "CRE needs View Channel, Send Messages, Embed Links, Attach Files and Read Message History.";

export function preflight({ctl, probe}, selection) {
	const {guild, channel} = selection;
	const servers = ctl(["discord", "servers"]);
	check(servers.listed && servers.servers.some(s => s.id === guild && s.name === "Chat Relay E2E"),
		"Wrong CRE server");
	const channels = ctl(["discord", "channels", guild]);
	check(channels.listed && channels.channels.some(c => c.id === channel && c.name === "visual-review"),
		"Wrong visual review channel");
	const report = read(ctl, selection);
	const target = {...selection, bot: report.applicationId, revision: report.revision, disabledCommand: true};
	check(id(target.bot), "Missing application ID");
	checkPack(report, target);
	const saved = commands(ctl);
	const remote = probe("inventory", target);
	if (!target.researchOnly) {
		available(report, target);
		check(remote.registry, "Check missing or renamed emojis across the server registry before testing.");
		check(!Object.hasOwn(saved, target.name) && !remote.command, "Discord command name is already in use");
		savePreview(ctl, target);
	}
	const busy = ctl(["icons", "job"]).job;
	check(!busy || ["complete", "failed", "cancelled"].includes(busy.state), "Another emoji job is active");
	const {artwork, size, canPost} = probe("check", target);
	check(canPost !== false, CARD_ACCESS);
	check(/^[0-9a-f]{64}$/.test(artwork), "Research artwork unavailable");
	check(Number.isInteger(size) && size > 128 && size <= MAX_SIDE,
		"Expected native Mining productivity artwork");
	return {
		target: {...target, artwork, size}, before: baseline(report, saved, remote),
		previousJob: busy?.id, phase: "ready",
	};
}

export function restored({ctl, probe}, {target, before}) {
	const report = read(ctl, target);
	checkPack(report, target);
	const current = baseline(report, commands(ctl), probe("inventory", target));
	// Prior receipts did not include a registry fingerprint.
	if (!Object.hasOwn(before, "registry")) { delete current.registry; }
	check(same(before, current), "Discord or saved inventory changed. Compare with the original before retrying.");
}

function registration({ctl, probe}, t, before) {
	const saved = commands(ctl)[t.name];
	const {command} = probe("inventory", t);
	if (!command && !saved) { return null; }
	check(same(saved, savedCommand(t)) && command?.matches && id(command.id) && id(command.version)
		&& !before.commands.some(([old]) => old === command.id), "Command ownership is uncertain. Inspect CRE.");
	return {id: command.id, version: command.version};
}

function savePreview(ctl, t) {
	const args = ["commands", "save", t.name, "-"];
	const data = savedCommand(t);
	const plan = ctl(args, data);
	check(plan.applied === false && plan.review && plan.applicationId === t.bot && plan.name === t.name
		&& plan.before === null && same(data, plan.after), "Unexpected save preview");
	return {args, data, plan};
}

function addCommand(io, state, record) {
	const {target: t, before} = state;
	const {args, data, plan} = savePreview(io.ctl, t);
	check(!registration(io, t, before), "Command appeared before save");
	record({phase: "command"});
	const result = io.ctl([...args, "--apply", plan.review], data);
	check(result.applied && !result.note && result.name === t.name, "Command save unconfirmed");
	const command = registration(io, t, before);
	check(command, "Missing Discord registration");
	record({command});
	check(same(io.ctl(["commands", "get", t.name]), data), "Saved command did not round-trip");
}

function removeCommand(io, state, record, recovering) {
	const {target: t, before} = state;
	const current = registration(io, t, before);
	if (!current && (state.command || recovering)) { return; }
	check(current && (!state.command || same(state.command, current)), "Missing or changed command. Inspect CRE.");
	// A lost save reply is recoverable only with both copies of the unique run-specific definition.
	if (!state.command) { record({command: current}); }
	const args = ["commands", "delete", t.name];
	const plan = io.ctl(args);
	check(plan.applied === false && plan.review && plan.name === t.name && plan.applicationId === t.bot
		&& plan.after === null && same(plan.before, savedCommand(t))
		&& same(registration(io, t, before), current), "Command changed before cleanup");
	const result = io.ctl([...args, "--apply", plan.review]);
	check(result.applied && !result.note && result.name === t.name, "Command deletion unconfirmed");
}

async function completed({ctl, pause = wait}, t, jobId) {
	for (let n = 0; n < 30; n++) {
		const {job} = ctl(["icons", "job", "--expect", jobId]);
		check(job?.id === jobId && job.serverId === t.guild && job.packId === t.pack && job.total === 1,
			"Missing or different job. Inspect CRE.");
		if (job.state === "complete" && job.created === 1) { return; }
		check(job.state === "running", "Upload not confirmed. Inspect CRE.");
		await pause(1000);
	}
	throw new Error("Upload still pending. Check its status before recovery.");
}

function linkedEmoji({ctl, probe}, {target: t, before, emoji}) {
	const report = read(ctl, t);
	checkPack(report, t);
	const {emojis} = probe("inventory", t);
	const row = report.rows.find(r => r.selector === item(t));
	const entry = emojis.find(([key]) => key === row?.emojiId);
	if (emoji && !emojis.some(([key]) => key === emoji.id) && !row?.emojiId) {
		check(row?.state === "new", "Check the server registry after deletion. The test link is still present.");
		return null;
	}
	check(entry?.[2] && id(row.emojiId) && !before.emojis.some(([key]) => key === row.emojiId)
		&& row.state === "unchanged" && !row.conflict && row.removal?.entries === 1 && row.removal.packs === 1
		&& row.removal.fingerprint && report.rows.filter(r => r.emojiId === row.emojiId).length === 1,
	"Emoji identity or links changed. Inspect CRE.");
	if (!emoji) {
		check(report.used === before.used + 1 && same(emojis.filter(([key]) => key !== row.emojiId), before.emojis),
			"Unexpected Discord inventory change during creation");
	}
	return {id: row.emojiId, fingerprint: row.removal.fingerprint, stamp: entry[1]};
}

async function addEmoji(io, state, record) {
	const {target: t} = state;
	const report = read(io.ctl, t);
	checkPack(report, t);
	available(report, t);
	const plan = io.ctl(["icons", "add", item(t), ...edit(t)]);
	check(plan.applied === false && plan.review && plan.serverId === t.guild && plan.serverName === report.server.name
		&& plan.applicationId === t.bot && plan.packId === t.pack && plan.revision === t.revision
		&& plan.creates === 1 && plan.remaining > 0 && plan.expires > Date.now()
		&& same(plan.rows, [{category: "item", id: t.item, action: "create"}]), "Unexpected upload preview");
	const remote = io.probe("inventory", t);
	check(same(remote.emojis, state.before.emojis) && remote.registry === state.before.registry,
		"Discord inventory or registry changed before upload");
	record({phase: "emoji", job: plan.review});
	const {job} = io.ctl(["icons", "apply", plan.review]);
	check(job?.id === plan.review, "Different upload job");
	await completed(io, t, plan.review);
	record({emoji: linkedEmoji(io, state)});
}

async function removeEmoji(io, state, record, recovering) {
	const {target: t} = state;
	if (!state.emoji) {
		if (recovering) {
			const {job} = io.ctl(["icons", "job"]);
			if (!job || job.id === state.previousJob) { return; }
			if (job.id === state.job && ["failed", "cancelled"].includes(job.state) && job.created === 0) {
				return;
			}
		}
		await completed(io, t, state.job);
		record({emoji: linkedEmoji(io, state)});
	}
	const current = linkedEmoji(io, state);
	if (!current) { return; }
	check(same(current, state.emoji), "Emoji or links changed since upload");
	const args = ["icons", "remove", current.id, ...edit(t)];
	const plan = io.ctl(args);
	check(plan.applied === false && plan.review && plan.applicationId === t.bot && plan.id === current.id
		&& plan.serverId === t.guild && plan.serverName === "Chat Relay E2E" && plan.packId === t.pack
		&& plan.impact?.entries === 1 && plan.impact.packs === 1 && plan.impact.fingerprint === current.fingerprint
		&& same(plan.linked, [item(t)]) && same(current, linkedEmoji(io, state)), "Unexpected removal impact");
	const result = io.ctl([...args, "--apply", plan.review]);
	check(result.applied && result.id === current.id, "Emoji deletion unconfirmed");
}

export async function cleanup(io, state, record, recovering = false) {
	if (state.phase === "command") { removeCommand(io, state, record, recovering); }
	if (state.phase === "emoji") { await removeEmoji(io, state, record, recovering); }
	// Even when the connection died before creation, verify both complete
	// inventories before closing the journal. Missing job history alone is no proof.
	restored(io, state);
	record({phase: "ready"});
}

export async function exercise(io, state, record) {
	for (const add of [addCommand, addEmoji]) {
		try {
			await add(io, state, record);
		} finally {
			await cleanup(io, state, record);
		}
		io.log(add === addCommand ? "Disabled command verified and removed." : "Server emoji verified and removed.");
	}
}
