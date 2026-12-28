import assert from "node:assert/strict";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {makePack, savePack} from "../scripts/acceptance/pack.mjs";
import {publish} from "../scripts/acceptance/publish.mjs";

const guild = {id: "100000000000000001", name: "Chat Relay E2E"};
const channel = {id: "100000000000000002", name: "change-log", guild_id: guild.id, type: 0};
const url = `https://discord.com/channels/${guild.id}/${channel.id}`;

async function setup(t) {
	const root = await mkdtemp(join(tmpdir(), "relay-acceptance-"));
	t.after(() => rm(root, {recursive: true}));
	const pack = await makePack(name => Buffer.from(name));
	const report = await savePack(root, pack);
	const posts = [];
	const lines = [];
	const rest = {
		get(route) {
			if (route === `/guilds/${guild.id}`) { return guild; }
			assert.equal(route, `/channels/${channel.id}`);
			return channel;
		},
		post(route, {body, files}) {
			assert.equal(route, `/channels/${channel.id}/messages`);
			posts.push({body, files});
			return {
				id: `20000000000000000${posts.length}`, channel_id: channel.id, content: body.content,
				attachments: files.map(({name, data}) => ({filename: name, size: data.length})),
			};
		},
	};
	const options = {
		root, receipts: join(root, "receipts"), log: line => lines.push(line), connect: () => rest,
		env: {CHAT_RELAY_CRE_CHANNEL: url, CHAT_RELAY_CRE_BOT_TOKEN: "test-only"},
	};
	const run = (args = ["--approve", pack.id]) => publish(args, options);
	return {root, pack, report, posts, lines, rest, options, run};
}

test("offline review bundles all images and captions without external resources", async t => {
	const {report, pack, root} = await setup(t);
	const html = await readFile(report, "utf8");
	assert.equal(html.match(/data:image\/png;base64,/g).length, 12);
	assert.doesNotMatch(html, /https?:\/\//);
	const captions = await readFile(join(root, pack.id, "captions.txt"), "utf8");
	assert.equal(captions, pack.groups.map(group => group.content).join("\n\n"));
	await assert.rejects(makePack(() => undefined), /Missing capture/);
});

test("no Discord connection before explicit approval, a matching pack and a channel URL", async t => {
	const {run, options, pack, root} = await setup(t);
	options.connect = () => assert.fail("unexpected connection");
	await assert.rejects(run([]), /checklist/);
	await assert.rejects(run([pack.id]), /checklist/);
	await assert.rejects(run(["--approve", "../outside"]), /review ID/);
	options.env.CHAT_RELAY_CRE_CHANNEL = `${url}/1234`;
	await assert.rejects(run(), /CHANNEL/);
	options.env.CHAT_RELAY_CRE_CHANNEL = url;
	await writeFile(join(root, pack.id, "off.png"), "edited after review");
	await assert.rejects(run(), /changed/);
});

test("editing the displayed captions or checklist invalidates the local review before connecting", async t => {
	const {root, pack, options, run} = await setup(t);
	options.connect = () => assert.fail("unexpected connection");
	for (const name of ["captions.txt", "review.html"]) {
		const path = join(root, pack.id, name);
		const original = await readFile(path, "utf8");
		await writeFile(path, original.replace("Use the pencil", "Edited caption"));
		await assert.rejects(run(), /changed/);
		await writeFile(path, original);
	}
});

test("wrong guild, channel or thread is rejected before each post", async t => {
	const {rest, posts, run} = await setup(t);
	const get = rest.get;
	for (const change of [{name: "general"}, {type: 11}, {guild_id: "0"}, {id: "0"}]) {
		rest.get = route => (route.startsWith("/channels") ? {...channel, ...change} : get(route));
		await assert.rejects(run(), /Refusing/);
	}
	rest.get = () => ({...guild, name: "another guild"});
	await assert.rejects(run(), /Refusing/);
	assert.equal(posts.length, 0);
	rest.get = route => (posts.length ? {...guild, name: "renamed"} : get(route));
	await assert.rejects(run(), /Refusing/);
	assert.equal(posts.length, 1);
	rest.get = get;
	await run();
	assert.equal(posts.length, 4);
});

test("overlapping publishes and reruns send each caption once with the reviewed files", async t => {
	const {posts, lines, run, pack} = await setup(t);
	const results = await Promise.allSettled([run(), run()]);
	for (const result of results) {
		if (result.status === "rejected") { assert.match(result.reason.message, /Unconfirmed upload/); }
	}
	await run();
	assert.equal(posts.length, 4);
	for (const [i, {body, files}] of posts.entries()) {
		assert.equal(body.content, pack.groups[i].content);
		assert.deepEqual(body.allowed_mentions, {parse: []});
		assert.equal(body.enforce_nonce, true);
		assert.equal(body.nonce, pack.groups[i].id);
		assert.deepEqual(body.attachments.map(a => a.filename), files.map(f => f.name));
		for (const file of files) { assert.equal(file.data.toString(), file.name); }
	}
	assert.ok(lines.some(line => line.startsWith("Already shared")));
	assert.ok(lines.every(line => line.includes(url)));
});

test("recording a confirmed ID with a Windows line ending resumes at the next group", async t => {
	const {rest, run, options, pack, posts, lines} = await setup(t);
	const post = rest.post;
	rest.post = (...args) => {
		post(...args);
		throw new Error("lost response");
	};
	await assert.rejects(run(), /unconfirmed/);
	rest.post = post;
	const receipt = join(options.receipts, channel.id, `${pack.groups[0].id}.txt`);
	await writeFile(receipt, "200000000000000001\r\n");
	await run();
	assert.equal(lines[0], `Already shared · Notifications · ${url}/200000000000000001`);
	assert.deepEqual(posts.map(posted => posted.body.nonce), pack.groups.map(group => group.id));
});

test("an uncertain response or missing attachment blocks automatic retries and conceals REST details", async t => {
	for (const lost of [true, false]) {
		const {rest, run, posts, lines} = await setup(t);
		const post = rest.post;
		rest.post = (...args) => {
			const message = post(...args);
			if (lost) { throw new Error("test-only"); }
			return {...message, attachments: []};
		};
		await assert.rejects(run(), error => {
			assert.match(error.message, /receipt/);
			assert.doesNotMatch(error.message, /test-only/);
			return true;
		});
		await assert.rejects(run(), /Unconfirmed upload/);
		assert.equal(posts.length, 1);
		assert.equal(lines.length, 0);
	}
});
