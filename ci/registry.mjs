// Two network-disabled containers run this against the installed tarball and the same database.
import assert from "node:assert/strict";
import {hash} from "node:crypto";
import {readFile, readdir, stat, writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {join} from "node:path";
import {IconSync} from "@phidias0303/chat_relay/dist/node/lib/iconSync.js";
import {exportedIconLookup} from "@phidias0303/chat_relay/dist/node/lib/exportedIcons.js";
import {EmojiRateLimit} from "@phidias0303/chat_relay/dist/node/discord/index.js";

const directory = "database";
const phase = process.argv[2];
const applicationId = "111111111111111111";
const api = join(directory, "fake-inventory.json");
const journal = join(directory, `chat-relay-icons-${applicationId}.json`);
const plate = {category: "item", id: "iron-plate"};
const unit = {category: "item", id: "processing-unit"};
const pack = {id: 42, isDeleted: false, updatedAtMs: 1};
const require = createRequire(import.meta.resolve("@phidias0303/chat_relay"));
const {PNG} = require("pngjs");
const {AssetLibrary} = require("@solarcloud7/clusterio-asset-library");

const target = {packId: pack.id, revision: "test"};
if (phase === "create") {
	assert.deepEqual(await readdir(directory), []);
	const image = new PNG({width: 128, height: 64, fill: true});
	image.data.writeUInt32BE(0xaaaaffff, 0);
	image.data.writeUInt32BE(0xffccaaff, 64 * 4);
	const bytes = PNG.sync.write(image);
	const sha256 = hash("sha256", bytes);
	await writeFile(join(directory, `${sha256}.png`), bytes);
	const entries = [plate, unit].map(({id}, i) => ({
		category: "item", type: "item", name: id, sheet: 0, x: i * 64, y: 0, size: 64,
	}));
	await writeFile(join(directory, "catalog.json"), JSON.stringify({
		schema: 1, ...target, entries, sheets: [{sha256, bytes: bytes.length, width: 128, height: 64}],
	}));
	await writeFile(api, "[]");
}
const catalog = await AssetLibrary.openCatalog({...target, directory});

let attempts = 0;
const session = {
	applicationId, generation: Symbol("bot"),
	list: async () => JSON.parse(await readFile(api, "utf8")),
	async create(name, bytes) {
		attempts += 1;
		assert.equal(phase, "create");
		assert.equal(PNG.sync.read(bytes).width, 128);
		if (attempts === 1) { throw new EmojiRateLimit(0); }
		if (attempts === 3) { throw new Error("simulated interruption"); }
		const emoji = {name, id: "222222222222222222"};
		await writeFile(api, JSON.stringify([emoji]));
		return emoji;
	},
};
const sync = new IconSync({
	directory, session: () => session, pack: () => pack, packById: id => (id === pack.id ? pack : undefined),
	mayManage: user => user === "admin", warn: text => assert.fail(text),
}, exportedIconLookup(directory, {
	forPack(id) {
		assert.equal(id, pack.id);
		return catalog;
	},
}, text => assert.fail(text)));

if (phase === "create") {
	await sync.scan([1]);
	await assert.rejects(stat(journal), {code: "ENOENT"});
	const plan = await sync.plan("admin", 1, [plate]);
	assert.equal(attempts, 0);
	assert.equal((await sync.apply("admin", plan.id)).created, 1);
	assert.equal((await stat(journal)).mode & 0o777, 0o600);
	const interrupted = await sync.plan("admin", 1, [unit]);
	await assert.rejects(sync.apply("admin", interrupted.id), /simulated interruption/);
	assert.equal(attempts, 3);
} else {
	assert.equal(phase, "restore");
	const before = await readFile(journal, "utf8");
	assert.equal(sync.lookup(1, plate), undefined);
	const [report] = await sync.scan([1]);
	assert.equal(report.pending, 1);
	assert.deepEqual(sync.lookup(1, plate), (await session.list())[0]);
	assert.equal(sync.lookup(1, unit), undefined);
	const retry = await sync.plan("admin", 1, [unit]);
	assert.equal(retry.rows[0].action, "retry");
	const plan = await sync.plan("admin", 1, [plate]);
	assert.equal(plan.creates, 0);
	assert.equal((await sync.apply("admin", plan.id)).created, 0);
	session.applicationId = "333333333333333333";
	session.generation = Symbol("other bot");
	await sync.scan([1]);
	assert.equal(sync.lookup(1, plate), undefined);
	assert.equal(attempts, 0);
	assert.equal(await readFile(journal, "utf8"), before);
}
process.stdout.write(`Offline registry ${phase} passed\n`);
