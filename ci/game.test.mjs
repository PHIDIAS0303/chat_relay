import assert from "node:assert/strict";
import {test} from "node:test";
import {runGameTest} from "./game/test.mjs";

// Both builds can return the same cached image ID. No test owns that ID.
function fixture({missing, installError, badClient, buildError, tagged, runError, cleanupError, interrupt} = {}) {
	const calls = [];
	async function docker(...args) {
		calls.push(args);
		switch (args[0]) {
			case "volume":
				if (installError) {
					assert.ok(["create", "inspect"].includes(args[1]));
					return '[{"Labels":{"chat-relay.cache":"headless"}}]';
				}
				assert.equal(args[1], "inspect");
				return "[{}]";
			case "build":
				if (buildError) { throw buildError; }
				interrupt?.abort();
				return "sha256:cached";
			case "run":
				if (args.includes("check")) { return missing ? "" : "ready"; }
				if (args.includes("install")) { throw installError; }
				if (args.includes("--version")) { return badClient ? "" : "Version: 2.1.25 (linux64, full)"; }
				if (runError) { throw runError; }
				return "passed";
			case "image":
				if (args[1] === "ls") { return tagged ? "cached" : ""; }
				if (cleanupError) { throw cleanupError; }
				return "";
			default:
				assert.fail(`Unexpected Docker command ${args[0]}`);
		}
	}
	return {
		calls,
		run: (clientTest = false) => runGameTest(docker, {
			external: installError ? undefined : "games", clientTest, client: "client",
			signal: interrupt?.signal, print() {},
		}),
	};
}

function checkCleanup(calls) {
	const build = calls.find(args => args[0] === "build");
	const tag = build[build.indexOf("--tag") + 1];
	assert.match(tag, /^chat-relay-game:[a-f0-9-]+$/);
	for (const run of calls.filter(args => args[0] === "run" && !args.includes("install"))) {
		assert.ok(run.includes(tag) && run.includes("--rm"));
		assert.equal(run[run.indexOf("--pull") + 1], "never");
	}
	const removals = calls.filter(args => args[0] === "image" && args[1] === "rm");
	assert.deepEqual(removals, [["image", "rm", "--no-prune", tag]]);
	assert.equal(calls.at(-1)[0], "image");
	return tag;
}

test("parallel game runs use separate tags and remove only their own tag", async () => {
	const first = fixture();
	const second = fixture();
	await Promise.all([first.run(), second.run()]);
	assert.notEqual(checkCleanup(first.calls), checkCleanup(second.calls));
});

test("the client run uses the same cleanup after checking the full client", async () => {
	const {run, calls} = fixture();
	await run(true);
	assert.ok(calls.some(args => args.includes("WITH_CLIENT=true")));
	assert.ok(calls.some(args => args.includes("--client")));
	checkCleanup(calls);
});

test("an interruption during a build stops before the next container and still cleans up", async () => {
	const {run, calls} = fixture({interrupt: new AbortController()});
	await assert.rejects(run(), {name: "AbortError"});
	assert.ok(!calls.some(args => args[0] === "run"));
	checkCleanup(calls);
});

test("a cache, installer, client or game failure also releases the image", async () => {
	for (const [options, message] of [
		[{missing: true}, /External cache missing/],
		[{missing: true, installError: new Error("installation failed")}, /installation failed/],
		[{badClient: true}, /Expected a full Linux Factorio/],
		[{runError: new Error("suite failed")}, /suite failed/],
	]) {
		const {run, calls} = fixture(options);
		await assert.rejects(run(Boolean(options.badClient)), message);
		checkCleanup(calls);
	}
});

test("a failed build only removes its own tag if Docker already created it", async () => {
	for (const tagged of [false, true]) {
		const {run, calls} = fixture({buildError: new Error("build failed"), tagged});
		await assert.rejects(run(), /build failed/);
		const build = calls[1];
		const tag = build[build.indexOf("--tag") + 1];
		assert.deepEqual(calls[2], ["image", "ls", "--quiet", "--filter", `reference=${tag}`]);
		assert.deepEqual(calls.slice(3), tagged ? [["image", "rm", "--no-prune", tag]] : []);
	}
});

test("a cleanup error fails the check and preserves any earlier test error", async () => {
	const cleanupError = new Error("remove failed");
	const runError = new Error("suite failed");
	await assert.rejects(fixture({cleanupError}).run(), cleanupError);
	await assert.rejects(fixture({runError, cleanupError}).run(), error => {
		assert.ok(error instanceof AggregateError);
		assert.deepEqual(error.errors, [runError, cleanupError]);
		return true;
	});
});
