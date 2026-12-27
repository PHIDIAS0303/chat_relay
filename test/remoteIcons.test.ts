import {readdir} from "node:fs/promises";
import {PermissionFlagsBits, Routes} from "discord.js";
import {expect, vi} from "vitest";
import {IconJobRequest} from "../lib/iconMessages.js";
import {IconRegistry} from "../lib/iconRegistry.js";
import {modPack} from "./controller.js";
import {GUILD} from "./controllerFixtures.js";
import {Reply, refusal} from "./discord/fakeDiscord.js";
import {connectTo, publishing, replay} from "./lib/graphicsFixture.js";
import {it as base, read, write} from "./remoteCtl.js";

const APP = "444444444444444444";
const OTHER = "555555555555555555";
const KEEP = {id: "666666666666666666", name: "keep"};
const VIEW = [read, "core.mod_pack.list", "chat_relay.channel.check"];
const MANAGE = [...VIEW, write, "chat_relay.icons.manage", "chat_relay.server_emojis.manage"];
const ALL = [...MANAGE, "chat_relay.icons.remove", "chat_relay.server_emojis.remove",
	"chat_relay.emojis.rename", "chat_relay.emojis.remove"];
const PACK = ["--pack", "42"];
const TARGET = ["--application", APP];
const IRON = "item:iron-plate";
const ALIAS = "item:plate-alias";
const SECOND = "space-location:nauvis";

const it = base.extend("open", ({start, discord, terminal}) => async (server = false, permissions = ALL) => {
	vi.stubEnv("CHAT_RELAY_ICON_RECONCILE", "false");
	const art = publishing();
	connectTo(art.provider);
	const route = server ? Routes.guildEmojis(GUILD) : Routes.applicationEmojis(APP);
	const entries = [{...KEEP}];
	const destination = server ? ["--server", GUILD] : [];
	discord.answer("GET", Routes.user("@me"), {id: APP, username: "Relay", avatar: null});
	discord.answer("GET", Routes.guildMember(GUILD, APP), {user: {id: APP}, roles: []});
	discord.answer("GET", Routes.guild(GUILD), {
		id: GUILD, owner_id: APP, name: "Factory", premium_tier: 0, features: [],
		roles: [{id: GUILD, permissions: String(PermissionFlagsBits.Administrator)}],
	});
	discord.answer("GET", route, () => (server ? entries : {items: entries}));
	discord.answer("POST", route, ({body}) => {
		const entry = {id: String(700000000000000000n + BigInt(entries.length)), name: (body as {name: string}).name};
		entries.push(entry);
		return entry;
	});
	const cluster = await start({"controller.default_mod_pack_id": 42}, {packs: [modPack()]});
	const ctl = terminal(cluster, permissions);
	const run = async <T = {review: string}>(command: string, ...args: string[]) => (
		ctl.run<T>("icons", command, ...args)
	);
	const add = (...items: string[]) => run("add", ...items, ...TARGET, ...PACK, ...destination);
	const wait = async () => vi.waitFor(async () => {
		const {job} = await cluster.call(new IconJobRequest());
		if (!job || ["running", "stopping"].includes(job.state)) { throw new Error("Still running"); }
		return job;
	});
	return {art, cluster, ...ctl, run, add, wait, destination, route, entries};
});

it.for([false, true])("reviews a shared upload and removes only its own emoji (server %s)", async (
	server, {open, directory, discord},
) => {
	const {run, add, wait, destination, route, entries} = await open(server);
	expect(await run("packs")).toMatchObject([{id: 42}]);
	const list = ["list", ...PACK, ...destination] as const;
	expect(await run(...list)).toMatchObject({applicationId: APP, used: 1, remaining: server ? 49 : 1999});
	const files = await readdir(directory);
	const plan = await add(IRON, ALIAS);
	expect(plan).toMatchObject({applicationId: APP, creates: 1, review: expect.any(String)});
	expect(discord.routes("POST")).toEqual([]);
	expect(await readdir(directory)).toEqual(files);
	expect(await run("apply", plan.review)).toMatchObject({job: {id: plan.review, state: "running"}});
	expect(await wait()).toMatchObject({state: "complete", created: 1});
	expect(await run("job")).toMatchObject({job: {state: "complete", created: 1}});
	expect(discord.routes("POST")).toEqual([route]);
	const {id} = entries[1];
	expect(await run(...list)).toMatchObject({used: 2});
	const remove = ["remove", id, ...TARGET, ...PACK, ...destination] as const;
	const check = await run(...remove);
	expect(check).toMatchObject({
		applied: false, id, impact: {entries: 2, packs: 1}, linked: expect.arrayContaining([IRON, ALIAS]),
	});
	expect(discord.routes("DELETE")).toEqual([]);
	const target = server ? Routes.guildEmoji(GUILD, id) : Routes.applicationEmoji(APP, id);
	discord.answer("DELETE", target, () => {
		entries.splice(1);
		return new Reply(204);
	});
	expect(await run(...remove, "--apply", check.review)).toMatchObject({applied: true});
	expect(discord.routes("DELETE")).toEqual([target]);
	expect(entries).toEqual([KEEP]);
});

it.for([false, true])("renames and deletes only reviewed external emojis (server %s)", async (
	server, {open, discord},
) => {
	const {run, destination, entries} = await open(server);
	const scope = [...TARGET, ...destination];
	const target = server ? Routes.guildEmoji(GUILD, KEEP.id) : Routes.applicationEmoji(APP, KEEP.id);
	expect(await run("external", ...destination)).toMatchObject({emojis: [KEEP]});
	const rename = ["rename", KEEP.id, "my_name", ...scope] as const;
	const {review} = await run(...rename);
	await expect(run("rename", KEEP.id, "wrong!", ...scope)).rejects.toThrow();
	expect(discord.routes("PATCH")).toEqual([]);
	discord.answer("PATCH", target, () => Object.assign(entries[0], {name: "my_name"}));
	await run(...rename, "--apply", review);
	expect(entries[0].name).toBe("my_name");
	const remove = ["remove", KEEP.id, "--external", ...scope] as const;
	const check = await run(...remove);
	entries[0].name = "renamed";
	await expect(run(...remove, "--apply", check.review)).rejects.toThrow(/review/i);
	expect(discord.routes("DELETE")).toEqual([]);
	discord.answer("DELETE", target, new Reply(204));
	await run(...remove, "--apply", (await run(...remove)).review);
	expect(discord.routes("DELETE")).toEqual([target]);
});

it("allows inventory reads without granting mutation permissions", async ({open, discord}) => {
	const {run, user, add, wait, entries} = await open(false, VIEW);
	expect(await run("list", ...PACK)).toMatchObject({used: 1});
	await expect(add(IRON)).rejects.toThrow("Permission denied");
	for (const name of MANAGE) { user.permissions.add(name); }
	await run("apply", (await add(IRON)).review);
	expect(await wait()).toMatchObject({state: "complete"});
	const remove = ["remove", entries[1].id, ...PACK, ...TARGET] as const;
	await expect(run(...remove, "--apply", (await run(...remove)).review)).rejects.toThrow("Permission denied");
	expect(discord.routes("DELETE")).toEqual([]);
});

it("refuses a wrong bot, bad selectors, unknown pack and a full server", async ({open, discord}) => {
	const {run, add, destination, entries} = await open(true);
	await expect(run("add", IRON, "--application", OTHER, ...PACK, ...destination)).rejects.toThrow(/application/i);
	await expect(run("add", IRON, ...TARGET, "--pack", "12", ...destination)).rejects.toThrow();
	await expect(add("unknown:prototype")).rejects.toThrow();
	await expect(add(IRON, IRON)).rejects.toThrow();
	await expect(run("remove", KEEP.id, ...TARGET, ...destination)).rejects.toThrow();
	while (entries.length < 50) {
		entries.push({id: String(600000000000000000n + BigInt(entries.length)), name: `other_${entries.length}`});
	}
	await expect(add(IRON)).rejects.toThrow(/slots/);
	expect(discord.routes("POST")).toEqual([]);
	expect(discord.routes("DELETE")).toEqual([]);
});

it("refuses changed artwork and gives an actionable result for a failed upload", async ({open, discord}) => {
	const {run, add, art, wait} = await open();
	const {review} = await add(IRON);
	art.publish(replay());
	await run("apply", review);
	expect(await wait()).toMatchObject({state: "failed", created: 0});
	expect(await run("job")).toMatchObject({job: {state: "failed"}, problem: expect.any(String)});
	expect(process.exitCode).toBe(1);
	expect(discord.routes("POST")).toEqual([]);
});

it("reports a partial upload without repeating the failed create", async ({open, discord}) => {
	const {run, add, route, wait, entries} = await open();
	discord.answerOnce("POST", route, ({body}) => {
		const created = {id: OTHER, name: (body as {name: string}).name};
		entries.push(created);
		return created;
	});
	discord.answerOnce("POST", route, refusal(500, 0, "unconfirmed"));
	const {review} = await add(IRON, SECOND);
	await run("apply", review);
	expect(await wait()).toMatchObject({state: "failed", created: 1, total: 2});
	expect(await run("job")).toMatchObject({
		job: {state: "failed", created: 1, total: 2}, problem: expect.stringMatching(/icons add/),
	});
	expect(process.exitCode).toBe(1);
	expect(await add(IRON, SECOND)).toMatchObject({rows: [{action: "reuse"}, {action: "retry"}]});
	expect(discord.routes("POST")).toEqual([route, route]);
});

it("stops a reviewed deletion if a different pack now shares the emoji", async ({open, directory, discord}) => {
	const {run, add, wait, entries} = await open();
	await run("apply", (await add(IRON)).review);
	expect(await wait()).toMatchObject({state: "complete"});
	const remove = ["remove", entries[1].id, ...TARGET, ...PACK] as const;
	const {review} = await run(...remove);
	const registry = new IconRegistry(directory, APP);
	const data = await registry.read();
	data.bindings.push({...data.bindings[0], packId: 43});
	await registry.write(data);
	await expect(run(...remove, "--apply", review)).rejects.toThrow(/review/i);
	expect(await run(...remove)).toMatchObject({impact: {packs: 2}});
	expect(discord.routes("DELETE")).toEqual([]);
});

it("rejects superseded or expired upload reviews before writing to Discord", async ({open, discord}) => {
	const {add, run, wait} = await open();
	const first = await add(IRON);
	const next = await add(SECOND);
	await expect(run("apply", first.review)).rejects.toThrow(/check icons job/i);
	await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
	await run("apply", next.review);
	expect(await wait()).toMatchObject({id: next.review, state: "failed", created: 0});
	expect(discord.routes("POST")).toEqual([]);
});

it("cancels only the named job before its first upload", async ({open, discord}) => {
	const {add, run, wait} = await open();
	const {review} = await add(IRON, SECOND);
	const pause = Promise.withResolvers<void>();
	const original = IconRegistry.prototype.read;
	vi.spyOn(IconRegistry.prototype, "read").mockImplementationOnce(async function(this: IconRegistry) {
		await pause.promise;
		return original.call(this);
	});
	try {
		await run("apply", review);
		const other = "00000000-0000-0000-0000-000000000000";
		await expect(run("job", "--cancel", review, "--expect", other)).rejects.toThrow(/same job/);
		await expect(run("job", "--cancel", other)).rejects.toThrow("Job changed");
		expect(await run("job")).toMatchObject({job: {state: "running"}});
		expect(await run("job", "--cancel", review)).toMatchObject({job: {state: "stopping"}});
	} finally {
		pause.resolve();
	}
	expect(await wait()).toMatchObject({id: review, state: "cancelled", created: 0});
	expect(discord.routes("POST")).toEqual([]);
});

it("reports an unconfirmed cancellation without repeating the request", async ({open}) => {
	const {run, send} = await open();
	send.mockRejectedValueOnce(new Error("private connection detail"));
	await expect(run("job", "--cancel", "00000000-0000-0000-0000-000000000000")).rejects.toThrow(/check icons job/i);
	expect(send).toHaveBeenCalledOnce();
});

it("does not mistake a later dashboard job or a missing job for the reviewed upload", async ({open}) => {
	const {run, add, wait} = await open();
	const first = await add(IRON);
	await expect(run("job", "--expect", first.review)).rejects.toThrow(/job/i);
	await run("apply", first.review);
	expect(await wait()).toMatchObject({state: "complete"});
	const second = await add(SECOND);
	await run("apply", second.review);
	expect(await wait()).toMatchObject({state: "complete"});
	await expect(run("job", "--expect", first.review)).rejects.toThrow(/job/i);
	expect(await run("job", "--expect", second.review)).toMatchObject({job: {id: second.review, state: "complete"}});
});

it("distinguishes missing Discord expression permissions from an empty inventory", async ({open, discord}) => {
	const {run, destination, add} = await open(true);
	discord.answer("GET", Routes.guild(GUILD), {
		id: GUILD, owner_id: OTHER, name: "Factory", premium_tier: 0, features: [],
		roles: [{id: GUILD, permissions: "0"}],
	});
	const list = await run<{rows: {addable: boolean}[]}>("list", ...PACK, ...destination);
	expect(list.rows.length).toBeGreaterThan(0);
	expect(list.rows.filter(row => row.addable)).toEqual([]);
	await expect(add(IRON)).rejects.toThrow(/Create Expressions/);
	await expect(run("external", ...destination)).rejects.toThrow(/Manage Expressions/);
	await expect(run("remove", KEEP.id, "--external", ...TARGET, ...destination)).rejects.toThrow(/Manage Expressions/);
	expect(discord.routes("DELETE")).toEqual([]);
});
