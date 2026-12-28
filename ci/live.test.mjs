// Exercise the local operator workflow with no Docker, credentials, network or user profile.
import assert from "node:assert/strict";
import {mkdtemp, readFile, readdir, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {PermissionFlagsBits as bits} from "discord.js";
import {PNG} from "pngjs";
import {
	canPostCard, checkChannel, checkImage, checkRoute, findSample, guardedSend, registryFingerprint,
} from "../scripts/live/probe.mjs";
import {options, run} from "../scripts/live/run.mjs";
import {findArtwork, verifyScreenshot} from "../scripts/live/visual.mjs";

const guild = "100000000000000001";
const channel = "100000000000000002";
const bot = "100000000000000003";
const link = `https://discord.com/channels/${guild}/${channel}`;
const size = 260;
const native = new PNG({width: size, height: size});
native.data.fill(255);
native.data.fill(32, 0, size * size * 2);
const png = PNG.sync.write(native);
const art = checkImage(png);
const args = [link, "10", "42", "battery"];
const live = options(["--live", ...args], {});
const recover = options(["--recover", link], {});
const destination = {id: guild, name: "Chat Relay E2E"};
const room = {id: channel, guild_id: guild, name: "visual-review", type: 0};
const emoji = "200000000000000001";
const slash = "200000000000000002";
const message = "200000000000000003";
const registration = {id: slash, version: "300000000000000001", matches: true};
const existing = ["400000000000000001", "unrelated", true];
const jobId = "12345678-1234-1234-1234-123456789abc";

async function setup(t) {
	const directory = await mkdtemp(join(tmpdir(), "relay-live-"));
	t.after(() => rm(directory, {recursive: true, force: true}));
	const writes = [];
	const report = {
		applicationId: bot, packId: 42, revision: "revision", pending: 0,
		server: {...destination, canCreate: true}, used: 1, remaining: 49,
		rows: [{selector: "item:battery", state: "new", imageGroup: 2, addable: true}],
	};
	const db = {existing: {run: "private definition"}};
	const discord = {emojis: [existing], commands: [], registry: "1".repeat(64)};
	const plan = {
		review: jobId, applied: false, applicationId: bot, serverId: guild, serverName: destination.name,
		packId: 42, revision: report.revision, remaining: 49, creates: 1, expires: Date.now() + 300000,
		rows: [{category: "item", id: "battery", action: "create"}],
	};
	let job;
	function ctl(argv, input) {
		const [tree, action, name] = argv;
		const change = argv.includes("--apply");
		const op = `${tree} ${action}`;
		if (tree === "icons" && ["list", "add", "remove"].includes(action)) {
			assert.equal(argv[argv.indexOf("--server") + 1], guild);
		}
		switch (op) {
			case "discord servers": return {listed: true, servers: [destination]};
			case "discord channels": return {listed: true, channels: [room]};
			case "commands list": return db;
			case "commands get": return db[name];
			case "commands save":
			case "commands delete": {
				if (!change) {
					return {name, applied: false, review: "checked", applicationId: bot,
						before: db[name] ?? null, after: input ?? null};
				}
				assert.equal(argv.at(-1), "checked");
				assert.match(name, /^cr-check-[0-9a-f]{12}$/);
				writes.push(op);
				if (input) {
					assert(!db[name] && !discord.command);
					assert.equal(input.enabled, false);
					assert.equal(input.allowDiscordAdmins, false);
					assert.deepEqual(input.roles, []);
					assert.deepEqual(input.people, []);
					assert.deepEqual(input.servers, [10]);
					assert.equal(input.guild, guild);
					db[name] = input;
					discord.command = {...registration};
					discord.commands.push([slash, "command"]);
				} else {
					delete db[name];
					delete discord.command;
					discord.commands = [];
				}
				return {applied: true, name, note: null};
			}
			case "icons list": return report;
			case "icons job":
				if (argv.includes("--expect")) { assert.equal(argv.at(-1), jobId); }
				return {job};
			case "icons add": return plan;
			case "icons apply":
				assert.equal(name, jobId);
				writes.push(op);
				job = {id: name, state: "complete", serverId: guild, packId: 42, total: 1, created: 1};
				discord.emojis.push([emoji, "battery", true]);
				report.used += 1;
				Object.assign(report.rows[0], {state: "unchanged", emojiId: emoji, emojiName: "battery",
					removal: {entries: 1, packs: 1, fingerprint: "one"}});
				return {job};
			case "icons remove":
				assert.equal(name, emoji);
				if (!change) {
					return {...plan, id: name, linked: ["item:battery"], impact: report.rows[0].removal};
				}
				writes.push(op);
				discord.emojis.pop();
				report.used -= 1;
				Object.assign(report.rows[0], {
					state: "new", emojiId: undefined, removal: undefined, emojiName: undefined,
				});
				return {applied: true, id: name};
			default: throw new Error("Unexpected operation");
		}
	}
	const io = {
		ctl: (...inputs) => structuredClone(ctl(...inputs)),
		probe(action) {
			if (action === "inventory") { return structuredClone(discord); }
			if (action === "sample") { return {message, artwork: art, png: png.toString("base64")}; }
			if (action === "send") { writes.push(action); }
			return {artwork: art, size};
		},
		log() {}, pause() {},
	};
	const active = join(directory, `${guild}.json`);
	return {directory, io, report, discord, writes, plan, active, db, start: opts => run(opts ?? live, io, directory)};
}

test("live effects require a full explicit local command", async t => {
	for (const invalid of [[], args, ["--live"], ["--live", ...args, "--yes"], ["--recover", ...args],
		["--live", link, "bad", "42", "battery"], ["--live", "https://discord.com/channels/1/2", ...args.slice(1)]]) {
		assert.throws(() => options(invalid, {}));
	}
	assert.throws(() => options(["--live", ...args], {CI: "true"}));
	assert.throws(() => options(["--recover", link], {GITHUB_ACTIONS: "true"}));
	assert.throws(() => options(["--visual", "receipt.json"], {}));
	assert.deepEqual(options(["--visual", "record.json", "crop.jpg"], {}),
		{mode: "--visual", receipt: "record.json", screenshot: "crop.jpg"});
	const s = await setup(t);
	await s.start(options(["--check", ...args], {}));
	await s.start(recover);
	assert.deepEqual(s.writes, []);
	assert.deepEqual(await readdir(s.directory), []);
});

test("the research-only mode checks the destination and posts without command or emoji changes", async t => {
	const s = await setup(t);
	s.report.remaining = 0;
	s.report.server.canCreate = false;
	s.discord.registry = null; // Stale links matter only for an upload.
	const target = args.slice(0, 3);
	assert.throws(() => options(["--live-research", ...args], {}));
	assert.throws(() => options(["--live-research", ...target], {CI: "true"}));
	await s.start(options(["--check-research", ...target], {}));
	assert.deepEqual(s.writes, []);
	const ctl = s.io.ctl;
	s.io.ctl = argv => {
		assert(!argv.includes("save") && !argv.includes("add") && !argv.includes("--apply"));
		return ctl(argv);
	};
	await s.start(options(["--live-research", ...target], {}));
	assert.deepEqual(s.writes, ["send"]);
	const [receipt] = await readdir(s.directory);
	assert.equal(JSON.parse(await readFile(join(s.directory, receipt), "utf8")).target.size, 260);
});

test("a lost research-only post response recovers by reading the marker, never sending again", async t => {
	const s = await setup(t);
	const original = s.io.probe;
	s.io.probe = action => {
		const reply = original(action);
		if (action === "send") { throw new Error("Interrupted"); }
		return reply;
	};
	await assert.rejects(s.start(options(["--live-research", ...args.slice(0, 3)], {})), /Interrupted/);
	await s.start(recover);
	assert.deepEqual(s.writes, ["send"]);
});

test("a capped preview blocks a live write before creating a command or emoji", async t => {
	const s = await setup(t);
	const original = s.io.probe;
	s.io.probe = action => (action === "check" ? {artwork: art, size: 128} : original(action));
	await assert.rejects(s.start(), /native/);
	assert.deepEqual(s.writes, []);
});

test("a text-only destination or missing history cannot verify a research post", () => {
	const needed = [bits.ViewChannel, bits.SendMessages, bits.EmbedLinks, bits.AttachFiles, bits.ReadMessageHistory];
	const all = needed.reduce((permissions, bit) => permissions | bit);
	assert(canPostCard(all, bits));
	assert(canPostCard(~0n, bits));
	for (const permission of needed) { assert(!canPostCard(all & ~permission, bits)); }
});

test("missing image permissions block both live modes before any write", async t => {
	for (const mode of [live, options(["--live-research", ...args.slice(0, 3)], {})]) {
		const s = await setup(t);
		const original = s.io.probe;
		s.io.probe = action => (action === "check" ? {canPost: false, artwork: art, size} : original(action));
		await assert.rejects(s.start(mode), /Attach Files/);
		assert.deepEqual(s.writes, []);
		assert.deepEqual(await readdir(s.directory), []);
	}
});

test("revoked image permissions leave no unfindable post or temporary resources in either mode", async t => {
	for (const mode of [live, options(["--live-research", ...args.slice(0, 3)], {})]) {
		const s = await setup(t);
		const original = s.io.probe;
		s.io.probe = action => {
			assert.notEqual(action, "sample");
			return action === "send" ? {canPost: false} : original(action);
		};
		await assert.rejects(s.start(mode), /Attach Files/);
		const prior = [...s.writes];
		await s.start(recover);
		assert.deepEqual(s.writes, prior);
		if (mode.researchOnly) { assert.deepEqual(s.writes, []); }
		assert(!s.writes.includes("send"));
		assert.deepEqual(s.discord.emojis, [existing]);
		assert.deepEqual(s.discord.commands, []);
		assert(!(await readdir(s.directory)).includes(`${guild}.json`));
	}
});

test("the Discord download can exceed the old byte cap and must match the exact native dimensions", () => {
	const tile = new PNG({width: 272, height: 272});
	let seed = 42;
	for (let i = 0; i < tile.data.length; i++) {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		tile.data[i] = seed >>> 24;
	}
	const bytes = PNG.sync.write(tile);
	assert(bytes.length > 131072);
	const expected = checkImage(bytes);
	assert.equal(checkImage(bytes, expected, undefined, 272), expected);
	assert.throws(() => checkImage(bytes, expected, undefined, 256));
	assert.throws(() => checkImage(Buffer.concat([bytes, Buffer.alloc(512 * 1024)])));
});

test("the native visual match fails if only the floating badge is missing", () => {
	const tile = new PNG({width: size, height: size});
	tile.data.fill(255);
	const screen = new PNG({width: size, height: size});
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const offset = (y * size + x) * 4;
			tile.data.fill(135 + (x + y) % 100, offset, offset + 3);
		}
	}
	PNG.bitblt(tile, screen, 0, 0, size, size, 0, 0);
	for (let y = size - 62; y < size; y++) {
		for (let x = size - 62; x < size; x++) {
			const offset = (y * size + x) * 4;
			tile.data.fill(5, offset, offset + 3);
		}
	}
	assert.equal(findArtwork(screen, tile), null);
	PNG.bitblt(tile, screen, 0, 0, size, size, 0, 0);
	assert.deepEqual(findArtwork(screen, tile), {size, error: 0});
});

test("visual check locates a full thumbnail in a message and rejects blank, wrong or clipped art", () => {
	const tile = new PNG({width: 80, height: 80});
	const crop = new PNG({width: 160, height: 100});
	tile.data.fill(255);
	crop.data.fill(255);
	assert.equal(findArtwork(crop, tile), null);
	for (let i = 0; i < tile.data.length; i += 4) {
		tile.data[i] = (i / 4) % 255;
		tile.data[i + 1] = (i / 320) % 255;
		tile.data[i + 2] = 20;
	}
	assert.equal(findArtwork(crop, tile), null);
	PNG.bitblt(tile, crop, 0, 0, 80, 80, 61, 7);
	assert.deepEqual(findArtwork(crop, tile), {size: 80, error: 0});
	crop.data.fill(0, 0, 160 * 50 * 4);
	assert.equal(findArtwork(crop, tile), null);
	crop.data.fill(0);
	PNG.bitblt(tile, crop, 0, 0, 32, 32, 61, 7);
	assert.equal(findArtwork(crop, tile), null);
});

test("visual checks reject incomplete receipts or changed artwork before opening Chromium", async t => {
	const s = await setup(t);
	const crop = join(s.directory, "image.png");
	const tile = new PNG({width: 128, height: 128});
	tile.data.fill(255);
	const bytes = PNG.sync.write(tile);
	await writeFile(crop, bytes);
	await writeFile(s.active, "{}");
	await assert.rejects(verifyScreenshot(s.active, crop), /completed research receipt/);
	await writeFile(s.active, JSON.stringify({
		phase: "complete", message, target: {artwork: art}, png: bytes.toString("base64"),
	}));
	await assert.rejects(verifyScreenshot(s.active, crop), /artwork differs/);
});

test("realistic round trip leaves exactly the original inventory and one verified post", async t => {
	const s = await setup(t);
	await s.start();
	assert.deepEqual(s.writes, ["commands save", "commands delete", "icons apply", "icons remove", "send"]);
	assert.deepEqual(s.discord.emojis, [existing]);
	const files = await readdir(s.directory);
	assert.equal(files.length, 1);
	const data = await readFile(join(s.directory, files[0]), "utf8");
	assert.doesNotMatch(data, /private definition|players online|checked/);
	assert.equal(JSON.parse(data).url, `${link}/${message}`);
	assert.equal(checkImage(Buffer.from(JSON.parse(data).png, "base64")), art);
	await s.start(recover);
	assert.equal(s.writes.length, 5);
});

test("unverified server emojis in any pack block uploads, even when the selected pack looks new", () => {
	const icon = {emojiId: existing[0], name: "old", digest: art};
	const registry = {icons: [icon], bindings: [{packId: 41, digest: art}]};
	const remote = {id: icon.emojiId, name: icon.name};
	const before = registryFingerprint(registry, [remote]);
	assert.match(before, /^[0-9a-f]{64}$/);
	assert.equal(registryFingerprint(registry, []), null);
	assert.equal(registryFingerprint(registry, [{...remote, name: "renamed"}]), null);
	assert.equal(registryFingerprint(registry, [{...remote, available: false}]), null);
	registry.bindings.push({packId: 42, digest: art});
	assert.notEqual(registryFingerprint(registry, [remote]), before);
});

test("stale links in another pack block a test before the command and again before upload", async t => {
	const s = await setup(t);
	s.discord.registry = null;
	await assert.rejects(s.start(), /registry/);
	assert.deepEqual(s.writes, []);
	const second = await setup(t);
	const ctl = second.io.ctl;
	second.io.ctl = (argv, input) => {
		const result = ctl(argv, input);
		if (argv[1] === "add") { second.discord.registry = "2".repeat(64); }
		return result;
	};
	await assert.rejects(second.start(), /inventory|registry/);
	assert(!second.writes.includes("icons apply"));
});

test("a Discord delete without the registry update cannot count as successful recovery", async t => {
	const s = await setup(t);
	const ctl = s.io.ctl;
	s.io.ctl = (argv, input) => {
		const result = ctl(argv, input);
		if (argv[1] === "remove" && argv.includes("--apply")) {
			s.discord.registry = null;
			s.report.rows[0].state = "missing";
			throw new Error("registry write failed");
		}
		return result;
	};
	await assert.rejects(s.start(), /registry write failed/);
	await assert.rejects(s.start(recover), /inventory|registry/);
	assert.equal(JSON.parse(await readFile(s.active, "utf8")).phase, "emoji");
	s.discord.registry = "1".repeat(64);
	s.report.rows[0].state = "new";
	await s.start(recover);
	assert.equal(s.writes.filter(op => op === "icons remove").length, 1);
});

test("refuse a collision, no slots, shared art, a wrong guild or a changed review", async t => {
	for (const alter of [
		s => { s.discord.command = {...registration}; },
		s => { s.report.remaining = 0; },
		s => { s.report.rows.push({imageGroup: 2}); },
		s => { s.report.server.id = bot; },
		s => { s.plan.rows[0].action = "reuse"; },
		s => { s.plan.creates = 2; },
		s => { s.plan.expires = 0; },
	]) {
		const s = await setup(t);
		alter(s);
		await assert.rejects(s.start());
		assert(!s.writes.includes("icons apply"));
		assert.deepEqual(s.discord.emojis, [existing]);
	}
});

for (const op of ["commands save", "icons apply", "commands delete", "icons remove"]) {
	test(`a lost ${op} reply does not repeat a write or abandon a proven test entry`, async t => {
		const s = await setup(t);
		const original = s.io.ctl;
		s.io.ctl = (argv, body) => {
			const result = original(argv, body);
			if (s.writes.at(-1) === op) {
				s.io.ctl = original;
				throw new Error("lost reply");
			}
			return result;
		};
		await assert.rejects(s.start(), /lost reply/);
		await assert.rejects(s.start(), /Unfinished/);
		await s.start(recover);
		assert.equal(s.writes.filter(w => w === op).length, 1);
		assert(!s.writes.includes("send"));
		assert.deepEqual(s.discord.emojis, [existing]);
		assert.deepEqual(s.discord.commands, []);
	});
}

test("recovery distinguishes a previous harness command from a changed one", async t => {
	const s = await setup(t);
	const ctl = s.io.ctl;
	s.io.ctl = (argv, body) => {
		const result = ctl(argv, body);
		if (s.writes.at(-1) === "commands save") {
			const command = s.db[argv[2]];
			command.enabled = true;
			delete command.allowDiscordAdmins;
			s.io.ctl = ctl;
		}
		return result;
	};
	await assert.rejects(s.start(), /ownership is uncertain/);
	const receipt = JSON.parse(await readFile(s.active, "utf8"));
	await assert.rejects(s.start(recover), /ownership is uncertain/);
	assert.deepEqual(s.writes, ["commands save"]);
	delete receipt.target.disabledCommand;
	await writeFile(s.active, JSON.stringify(receipt));
	await s.start(recover);
	assert.deepEqual(s.writes, ["commands save", "commands delete"]);
});

test("a reused registration name never authorizes removing a different version", async t => {
	const s = await setup(t);
	const original = s.io.ctl;
	s.io.ctl = (argv, body) => {
		if (argv[1] === "get") { s.discord.command.version = "400000000000000002"; }
		return original(argv, body);
	};
	await assert.rejects(s.start(), /changed command/);
	await assert.rejects(s.start(recover), /changed command/);
	assert.deepEqual(s.writes, ["commands save"]);
});

test("stop on an extra link, recover only when the original identity and impact are proven", async t => {
	const s = await setup(t);
	const original = s.io.ctl;
	s.io.ctl = (argv, body) => {
		if (argv[1] === "remove") { s.report.rows[0].removal.entries = 2; }
		return original(argv, body);
	};
	await assert.rejects(s.start());
	assert.deepEqual(s.writes, ["commands save", "commands delete", "icons apply"]);
	await assert.rejects(s.start({...recover, channel: bot}));
	s.io.ctl = original;
	s.report.rows[0].removal.entries = 1;
	s.discord.emojis[1][1] = "renamed";
	await assert.rejects(s.start(recover));
	s.discord.emojis[1][1] = "battery";
	await s.start(recover);
	assert.deepEqual(s.writes.slice(-2), ["icons apply", "icons remove"]);
});

test("CRE maintenance requires a matching default server or a usable regular channel on CRE", async () => {
	const target = {guild, channel};
	const route = {maintenance: channel, chat: null, server: guild};
	await checkRoute(route, target);
	await checkRoute({chat: channel, maintenance: null}, target);
	await assert.rejects(checkRoute({...route, server: bot}, target));
	await assert.rejects(checkRoute({...route, both: true}, target));
	const separate = {chat: slash, maintenance: channel};
	const allowed = {verdict: "ok", place: {guildId: guild}};
	await checkRoute(separate, target, id => { assert.equal(id, slash); return allowed; });
	await assert.rejects(checkRoute(separate, target, () => ({...allowed, place: {guildId: bot}})));
	await assert.rejects(checkRoute(separate, target, () => ({...allowed, verdict: "refused"})));
});

test("only a refusal before submitting the request can skip the marker lookup", async () => {
	const changed = await guardedSend(() => checkRoute(null, {guild, channel}));
	assert.deepEqual(changed, {skipped: true});
	const ctl = {send: async () => { throw new Error("lost response"); }};
	await assert.rejects(guardedSend(send => send(ctl, {})), /lost response/);
	assert.deepEqual(await guardedSend(send => send({send: request => request}, {ok: true})), {ok: true});
});

test("a changed route before dispatch leaves no message to find during recovery", async t => {
	const s = await setup(t);
	const original = s.io.probe;
	s.io.probe = action => {
		assert.notEqual(action, "sample");
		return action === "send" ? {skipped: true} : original(action);
	};
	await assert.rejects(s.start(), /before dispatch/);
	await s.start(recover);
	assert(!s.writes.includes("send"));
	assert.deepEqual(s.discord.emojis, [existing]);
	assert.deepEqual(s.discord.commands, []);
});

test("a lost send response is resolved by reading the exact marker without a repost", async t => {
	const s = await setup(t);
	const original = s.io.probe;
	s.io.probe = action => {
		const result = original(action);
		if (action === "send") { throw new Error("lost reply"); }
		return result;
	};
	await assert.rejects(s.start(), /lost reply/);
	assert.equal(JSON.parse(await readFile(s.active, "utf8")).phase, "post");
	await s.start(recover);
	assert.equal(s.writes.filter(w => w === "send").length, 1);
});

test("an unverified post keeps its receipt and cannot trigger another send", async t => {
	const s = await setup(t);
	const original = s.io.probe;
	s.io.probe = action => (action === "sample" ? {pending: true} : original(action));
	await assert.rejects(s.start(), /not found/);
	s.io.probe = action => (action === "sample" ? {message, artwork: "wrong"} : original(action));
	await assert.rejects(s.start(recover), /Incorrect research artwork/);
	await assert.rejects(s.start(), /Unfinished/);
	assert.equal(JSON.parse(await readFile(s.active, "utf8")).phase, "post");
	s.io.probe = original;
	await s.start(recover);
	assert.equal(s.writes.filter(w => w === "send").length, 1);
});

test("a running operator holds the lock across checkouts", async t => {
	const s = await setup(t);
	await writeFile(`${s.active}.lock`, JSON.stringify({pid: process.pid}));
	await assert.rejects(s.start());
	await assert.rejects(s.start(recover), /running/);
	assert.deepEqual(s.writes, []);
});

for (const rejected of ["commands save", "icons apply"]) {
	test(`recover a rejected ${rejected} before anything was created`, async t => {
		const s = await setup(t);
		const ctl = s.io.ctl;
		s.io.ctl = (argv, body) => {
			if (argv.slice(0, 2).join(" ") === rejected && (argv.includes("--apply") || argv[1] === "apply")) {
				throw new Error("connection failed before sending");
			}
			return ctl(argv, body);
		};
		await assert.rejects(s.start());
		const before = [...s.writes];
		await s.start(recover);
		assert.deepEqual(s.writes, before);
		assert(!before.includes(rejected));
		assert.equal(s.discord.emojis.length, 1);
		assert.equal(s.discord.commands.length, 0);
	});
}

test("no retry or cleanup for a replaced job, then resume only the original job", async t => {
	const s = await setup(t);
	const ctl = s.io.ctl;
	s.io.ctl = (argv, body) => {
		const value = ctl(argv, body);
		if (argv.includes("--expect")) { value.job.id = "different"; }
		return value;
	};
	await assert.rejects(s.start(), /different job/);
	await assert.rejects(s.start(recover), /different job/);
	assert.deepEqual(s.writes, ["commands save", "commands delete", "icons apply"]);
	s.io.ctl = ctl;
	await s.start(recover);
	assert.deepEqual(s.discord.emojis, [existing]);
	assert.deepEqual(s.writes.slice(2), ["icons apply", "icons remove"]);
});

test("refuse a changed pack before upload or cleanup, even if the emoji still looks right", async t => {
	const s = await setup(t);
	const ctl = s.io.ctl;
	s.io.ctl = (argv, body) => {
		const result = ctl(argv, body);
		if (argv[1] === "apply") { s.report.revision = "new pack"; }
		return result;
	};
	await assert.rejects(s.start(), /Wrong pack/);
	await assert.rejects(s.start(recover), /Wrong pack/);
	assert(!s.writes.includes("icons remove"));
});

test("a foreign job or failed preflight never starts the live test", async t => {
	for (const state of ["running", "stopping"]) {
		const s = await setup(t);
		const ctl = s.io.ctl;
		s.io.ctl = (argv, body) => (argv[1] === "job" ? {job: {state}} : ctl(argv, body));
		await assert.rejects(s.start(), /active/);
		assert.deepEqual(s.writes, []);
		assert.deepEqual(await readdir(s.directory), []);
	}
});

test("only the named CRE text channel, exact run, bot, PNG and main image qualify", () => {
	checkChannel({guild, channel}, destination, room);
	for (const wrong of [{name: "change-log"}, {type: 1}, {guild_id: bot}, {id: bot}]) {
		assert.throws(() => checkChannel({guild, channel}, destination, {...room, ...wrong}));
	}
	const url = `https://cdn.discordapp.com/attachments/${channel}/${message}/research.png?ex=hidden`;
	const image = {width: size, height: size, url};
	const sample = {
		id: message, author: {id: bot}, channel_id: channel, content: "Mining productivity at level 6 · CRE-123 -test",
		embeds: [{title: "Research Complete", image}],
	};
	const find = (...rows) => findSample(rows, {channel, bot, run: "123", size});
	assert.equal(find(sample).id, message);
	const old = {...sample, embeds: [{title: "Research Complete", thumbnail: {...image, width: 128, height: 128}}]};
	assert.throws(() => find(old));
	assert.equal(findSample([old], {channel, bot, run: "123"}).id, message);
	assert.equal(find({...sample, author: {id: channel}}, {...sample, content: "older"}), null);
	assert.throws(() => find(sample, sample));
	const badImages = [{width: 24}, {height: 24}, {url: "https://example.org/other"}, {url: url.replace(channel, bot)}];
	for (const bad of badImages) {
		assert.throws(() => find({...sample, embeds: [{title: "Research Complete", image: {...image, ...bad}}]}));
	}
	const picture = new PNG({width: 128, height: 128});
	picture.data.fill(0);
	assert.throws(() => checkImage(PNG.sync.write(picture)), /transparent/);
	picture.data.fill(255);
	const bytes = PNG.sync.write(picture);
	const expected = checkImage(bytes);
	assert.equal(checkImage(bytes, expected), expected);
	assert.throws(() => checkImage(bytes, art));
	assert.throws(() => checkImage(bytes.subarray(0, 12)));
	assert.throws(() => checkImage(bytes.subarray(0, 40)));
});
