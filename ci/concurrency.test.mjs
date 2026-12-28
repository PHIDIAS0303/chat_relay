import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {checkPrefix, liveMode} from "../scripts/concurrency/prefix.mjs";
import {original, prefix, settingsAdapter} from "../scripts/concurrency/settings.mjs";
import {requestGate} from "../scripts/concurrency/tabs.mjs";

test("the selected plugin write and later frames resume in order after the competing save", async () => {
	const gate = requestGate();
	const sent = [];
	const send = name => gate.send(name, () => sent.push(name));
	await gate.interleave("example:Save", () => {
		send("example:Read");
		send("example:Save");
		send("heartbeat");
	}, async () => {
		assert.deepEqual(sent, ["example:Read"]);
		await assert.rejects(gate.interleave("other", () => {}, () => {}), /one named request/);
		sent.push("competing save");
	});
	send("example:Save");
	assert.deepEqual(sent, ["example:Read", "competing save", "example:Save", "heartbeat", "example:Save"]);
});

test("if the other tab fails, never release the held request", async () => {
	const gate = requestGate();
	const sent = [];
	await assert.rejects(gate.interleave("write", () => gate.send("write", () => sent.push("write")),
		() => { throw new Error("Competing save failed"); }), /Competing save failed/);
	assert.deepEqual(sent, []);
	await assert.rejects(requestGate().interleave("missing", () => {}, assert.fail, 10), /No missing request/);
});

test("the local operator must explicitly opt in and cannot run live in CI", () => {
	for (const mode of ["--live", "--recover"]) {
		assert.equal(liveMode([mode], {}), mode);
		for (const key of ["CI", "GITHUB_ACTIONS", "PWDEBUG", "DEBUG", "NODE_DEBUG"]) {
			assert.throws(() => liveMode([mode], {[key]: "1"}));
		}
	}
	for (const args of [[], ["--live", "--recover"], ["--live", "http://elsewhere"], ["--force"]]) {
		assert.throws(() => liveMode(args, {}));
	}
});

test("the prefix-only adapter blocks unrelated and unguarded writes before forwarding", () => {
	const {classify} = settingsAdapter("[A]", "[B]");
	const name = "chat_relay:ControllerSettingsSaveRequest";
	const data = {expected: {[prefix]: original}, fields: {[prefix]: "[A]"}};
	assert.equal(classify({name, data}), "prefix");
	assert.equal(classify({name: "ControllerConfigGetRequest"}), undefined);
	for (const other of ["ControllerConfigSetRequest", "chat_relay:InstanceSettingsSaveRequest",
		"chat_relay:TestNotificationRequest", "another:SaveRequest"]) {
		assert.throws(() => classify({name: other, data}));
	}
	for (const extra of [{fields: {...data.fields, unrelated: true}}, {expected: {}},
		{fields: {[prefix]: "other"}}, {expected: {[prefix]: "other"}}, {routes: []}]) {
		assert.throws(() => classify({name, data: {...data, ...extra}}));
	}
});

test("the local stack can initialize other plugins without enabling subscriptions or changing their data", () => {
	const {classify} = settingsAdapter("[A]", "[B]");
	const storage = "subspace_storage:SetStorageSubscriptionRequest";
	const surface = "surface_export:SetSurfaceExportSubscriptionRequest";
	const conflicts = "surface_export:ListLineageConflictsRequest";
	const idle = {tree: false, transfers: false, logs: false, transferId: null};
	assert.equal(classify({name: storage, data: {storage: false}}), undefined);
	assert.equal(classify({name: surface, data: idle}), undefined);
	assert.equal(classify({name: conflicts, data: {instanceId: null}}), undefined);
	assert.throws(() => classify({name: storage, data: {storage: true}}));
	assert.throws(() => classify({name: surface, data: {...idle, logs: true}}));
	assert.throws(() => classify({name: conflicts, data: {instanceId: null, other: true}}));
	assert.throws(() => classify({name: "surface_export:ResolvePlatformLineageRequest", data: {instanceId: null}}));
});

async function setup(t) {
	const directory = await mkdtemp(join(tmpdir(), "relay-prefix-"));
	t.after(() => rm(directory, {recursive: true, force: true}));
	const state = {current: original, restored: [], exercises: 0, revision: 1};
	const io = {
		digest: "b".repeat(64),
		read: () => state.current,
		persisted: () => ({original: true, revision: String(state.revision)}),
		waitForSave: () => { state.revision += 1; },
		restore(expected) {
			assert.equal(state.current, expected);
			state.restored.push(expected);
			state.current = original;
		},
		exercise(first) {
			state.exercises += 1;
			state.current = first;
		},
	};
	const run = mode => checkPrefix(directory, mode, io);
	return {state, io, run};
}

test("a prefix in use before or during the check is never overwritten by cleanup", async t => {
	const {io, state, run} = await setup(t);
	state.current = "custom";
	await assert.rejects(run("--live"), /default/);
	assert.equal(state.exercises, 0);
	state.current = original;
	io.exercise = () => { state.current = "admin"; };
	await assert.rejects(run("--live"), /Another prefix/);
	await assert.rejects(run("--recover"), /Another prefix/);
	assert.equal(state.current, "admin");
	assert.deepEqual(state.restored, []);
});

test("a check requires an identified build before touching settings", async t => {
	const {io, state, run} = await setup(t);
	for (const digest of [undefined, "", "c".repeat(63), "x".repeat(64)]) {
		io.digest = digest;
		await assert.rejects(run("--live"), /build/);
	}
	assert.equal(state.exercises, 0);
	assert.deepEqual(state.restored, []);
});

test("a live check cannot start with an unsaved prefix change", async t => {
	const {io, state, run} = await setup(t);
	io.persisted = () => ({original: false, revision: "old"});
	await assert.rejects(run("--live"), /on disk/);
	assert.equal(state.exercises, 0);
});

test("an in-flight autosave can replace the old default file with a test prefix after the restore", async t => {
	const {io, state, run} = await setup(t);
	let disk = {original: true, revision: "old"};
	io.persisted = () => disk;
	io.waitForSave = () => { disk = {original: false, revision: "stale"}; };
	await assert.rejects(run("--live"), /on disk/);
	assert.equal(state.current, original);
	assert.equal(disk.revision, "stale");
	await assert.rejects(run("--live"), /Unfinished/);
	await assert.rejects(run("--recover"), /on disk/);
	io.waitForSave = () => { disk = {original: true, revision: "saved"}; };
	assert.ok(await run("--recover"));
	assert.equal(state.restored.length, 1);
	assert.equal(state.exercises, 1);
});

test("a failed disk probe still attempts the guarded restore and leaves a pending record", async t => {
	const {io, state, run} = await setup(t);
	const persisted = io.persisted;
	io.persisted = () => {
		if (state.exercises) { throw new Error("file unavailable"); }
		return persisted();
	};
	await assert.rejects(run("--live"), /file unavailable/);
	assert.equal(state.current, original);
	assert.equal(state.restored.length, 1);
	io.persisted = persisted;
	const wait = io.waitForSave;
	io.waitForSave = () => {};
	await assert.rejects(run("--recover"), /on disk/);
	io.waitForSave = wait;
	assert.ok(await run("--recover"));
	assert.equal(state.restored.length, 1);
});

test("a failure after the first write triggers restoration and still fails the check", async t => {
	const {io, state, run} = await setup(t);
	io.exercise = first => {
		state.current = first;
		throw new Error("tab closed");
	};
	await assert.rejects(run("--live"), /tab closed/);
	assert.equal(state.restored.length, 1);
	assert.equal(state.current, original);
});

test("interrupted cleanup needs explicit recovery on the same build and never replays the race", async t => {
	const {io, state, run} = await setup(t);
	const restore = io.restore;
	io.restore = () => { throw new Error("disconnected"); };
	await assert.rejects(run("--live"), /disconnected/);
	const marked = state.current;
	io.restore = restore;
	await assert.rejects(run("--live"), /Unfinished/);
	const digest = io.digest;
	io.digest = "c".repeat(64);
	await assert.rejects(run("--recover"), /controller and receipt/);
	assert.deepEqual(state.restored, []);
	io.digest = digest;
	const receipt = await run("--recover");
	const record = JSON.parse(await readFile(receipt, "utf8"));
	assert.deepEqual(Object.keys(record.target).sort(), ["digest", "run"]);
	assert.deepEqual(state.restored, [marked]);
	assert.equal(state.exercises, 1);
	assert.equal(state.current, original);
	assert.equal(await run("--recover"), null);
});
