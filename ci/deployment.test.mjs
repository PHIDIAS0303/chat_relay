import assert from "node:assert/strict";
import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {bindPath, checkGames, installation, plugin, replace, stopStack} from "../scripts/deployment.mjs";
import {buildHash, registeredPath} from "../scripts/installed.mjs";

async function fixture(t) {
	const root = await mkdtemp(join(tmpdir(), "chat-relay-"));
	t.after(() => rm(root, {recursive: true, force: true}));
	async function make(version) {
		const path = join(root, version);
		const main = `static/chat_relay-${version}.js`;
		for (const sub of ["dist/node", "dist/web/static", "module"]) {
			await mkdir(join(path, sub), {recursive: true});
		}
		await writeFile(join(path, "package.json"), JSON.stringify({name: "@phidias0303/chat_relay", version}));
		await writeFile(join(path, "dist/web/manifest.json"), JSON.stringify({main}));
		const files = [`dist/web/${main}`, "dist/node/controller.js", "dist/node/instance.js", "module/events.lua"];
		for (const file of files) {
			await writeFile(join(path, file), version);
		}
		return path;
	}
	const calls = [];
	return {
		calls, live: await make("old"), candidate: await make("new"), backup: join(root, "backup"),
		stop: () => calls.push("stop"), start: () => calls.push("start"), verify: () => calls.push("verify"),
	};
}

test("install and roll back using the exact saved copy", async t => {
	const op = await fixture(t);
	await replace(op);
	assert.equal(plugin(op.live).version, "new");
	assert.equal(plugin(op.backup).version, "old");
	assert.deepEqual(op.calls, ["stop", "start", "verify"]);
	await replace({...op, backup: op.candidate, candidate: op.backup});
	assert.equal(plugin(op.live).version, "old");
	assert.equal(plugin(op.candidate).version, "new");
});

test("invalid candidate fails before any stop", async t => {
	const op = await fixture(t);
	await writeFile(join(op.candidate, "package.json"), "{}");
	await assert.rejects(replace(op), /Unexpected plugin/);
	assert.deepEqual(op.calls, []);
});

for (const step of ["stop", "start", "verify"]) {
	test(`a failed ${step} restores and verifies the original`, async t => {
		const op = await fixture(t);
		let fail = true;
		const run = () => {
			op[step]();
			if (fail) {
				fail = false;
				throw new Error(step);
			}
		};
		await assert.rejects(replace({...op, [step]: run}), /Previous installation verified/);
		assert.equal(plugin(op.live).version, "old");
		assert.equal(plugin(op.candidate).version, "new");
		assert.deepEqual(op.calls.slice(-2), ["start", "verify"]);
	});
}

test("failed recovery reports both errors", async t => {
	const op = await fixture(t);
	await assert.rejects(replace({...op, verify() { throw new Error("health"); }}),
		error => error instanceof AggregateError && error.errors.length === 2);
	assert.equal(plugin(op.live).version, "old");
});

test("rollback restores the original even if stopping the failed build returns a nonzero exit code", async t => {
	const op = await fixture(t);
	const names = ["controller", "one", "two"];
	const states = new Map(names.map(name => [name, "running 0"]));
	function docker(command, ...args) {
		if (command === "inspect") { return states.get(args.at(-1)); }
		assert.equal(command, "stop");
		for (const name of args.slice(2)) {
			states.set(name, plugin(op.live).version === "new" ? "exited 1" : "exited 0");
		}
	}
	await assert.rejects(replace({
		...op,
		stop: options => stopStack(docker, names, options),
		start() { for (const name of names) { states.set(name, "running 0"); } },
		verify() { assert.equal(plugin(op.live).version, "old"); },
	}), /Previous installation verified/);
	assert.equal(plugin(op.live).version, "old");
});

test("an unclean initial stop or a restarting container blocks file swaps", () => {
	assert.throws(() => stopStack(() => "exited 1", ["controller"]), /Unclean stop/);
	assert.throws(() => stopStack(() => "restarting 1", ["controller"], {recovering: true}), /Cannot swap/);
});

test("Docker Desktop path aliases identify the same plugin directory", () => {
	assert.equal(bindPath("/run/desktop/mnt/host/c/repo"), bindPath("C:/repo"));
	assert.notEqual(bindPath("/host_mnt/c/other"), bindPath("C:/repo"));
});

const shared = "/clusterio/external_plugins";
const mount = {Type: "bind", Destination: shared, Source: "/run/desktop/mnt/host/c/stack/plugins"};
const embedded = "/clusterio/plugins/chat_relay";

test("the existing all-bind stack and image controller both require the actual registered path", () => {
	const detected = (path, mounts, controller = true) => (
		installation(path, mounts, "C:/stack/plugins", controller)
	);
	for (const controller of [true, false]) {
		assert.equal(detected(`${shared}/chat_relay`, [mount], controller), "shared");
	}
	assert.equal(detected(embedded, [{Destination: "/clusterio/plugins/surface_export"}]), "image");
	assert.throws(() => installation(embedded, [], "C:/stack/plugins", true, true), /only the hosts/);
	assert.equal(installation(`${shared}/chat_relay`, [mount], "C:/stack/plugins", true, true), "shared");
	assert.throws(() => detected(embedded, [], false));
	assert.throws(() => detected(embedded, [mount]));
	assert.throws(() => detected(`${shared}/chat_relay`, []));
	assert.throws(() => detected(`${shared}/other`, [mount]));
	assert.throws(() => detected(`${shared}/chat_relay`, [{...mount, Source: "C:/other"}]));
	assert.throws(() => detected(`${shared}/chat_relay`, [{...mount, Type: "volume"}]));
	assert.throws(() => detected(`${shared}/chat_relay`, [mount, {Destination: `${shared}/extra`}]));
	for (const Destination of ["/clusterio", "/clusterio/plugins", embedded, `${embedded}/dist`]) {
		assert.throws(() => detected(embedded, [{Destination}]));
	}
});

test("reject missing or ambiguous registrations and distinguish controller-only changes", async t => {
	for (const path of [embedded, `${shared}/chat_relay`]) {
		assert.equal(registeredPath([["chat_relay", path]]), path);
	}
	for (const path of ["plugins/chat_relay", "external_plugins/chat_relay", "./external_plugins/chat_relay"]) {
		assert.throws(() => registeredPath([["chat_relay", path]]));
	}
	for (const list of [[], [["chat_relay", embedded], ["chat_relay", embedded]], [["chat_relay", "/tmp"]]]) {
		assert.throws(() => registeredPath(list));
	}
	const {live} = await fixture(t);
	const before = buildHash(live);
	await writeFile(join(live, "package-lock.json"), "installation metadata");
	assert.equal(buildHash(live), before);
	await writeFile(join(live, "dist/node/controller.js"), "new");
	assert.notEqual(buildHash(live), before);
});

test("preflight requires one running game per connected host", () => {
	const hosts = [1, 2].map(id => ({id, connected: true}));
	const games = [1, 2].map(id => ({id, assignedHost: id, status: "running"}));
	assert.equal(checkGames(hosts, games).length, 2);
	assert.throws(() => checkGames(hosts.slice(1), games));
	assert.throws(() => checkGames(hosts, [games[0], {...games[1], assignedHost: 1}]));
	assert.throws(() => checkGames(hosts, [games[0], {...games[1], status: "stopped"}]));
});
