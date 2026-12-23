import assert from "node:assert/strict";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {runStages, stages} from "../scripts/verify.mjs";

const node = code => `node -e "${code}"`;

async function run(list) {
	const directory = await mkdtemp(join(tmpdir(), "relay-verify-"));
	const lines = [];
	await writeFile(join(directory, "first.log"), "from an earlier run");
	try {
		const passed = await runStages(list, {directory, print: line => lines.push(line)});
		const read = name => readFile(join(directory, `${name}.log`), "utf8");
		return {passed, text: lines.join("\n"), first: await read("first").catch(() => null)};
	} finally {
		await rm(directory, {recursive: true});
	}
}

test("a failed check is reported with its output while the others still finish", async () => {
	const {passed, text, first} = await run([{
		first: node("console.log('details'); process.exit(3)"),
		second: node("setTimeout(() => console.log('quiet'), 50)"),
	}]);
	assert.equal(passed, false);
	assert.match(text, /FAILED first/);
	assert.match(text, /details/);
	assert.match(text, /passed second/);
	assert.doesNotMatch(text, /quiet/);
	assert.match(first, /details/);
});

test("a failed build stops the checks, so none of them runs on an old one", async () => {
	const {passed, text, first} = await run([{build: node("process.exit(1)")}, {first: node("")}]);
	assert.equal(passed, false);
	assert.equal(first, null, "an old log remained");
	assert.doesNotMatch(text, /first/);
});

test("a command that cannot start is a failure", async () => {
	assert.equal((await run([{first: "relay-no-such-command"}])).passed, false);
});

test("every stage runs after the one before it has passed", async () => {
	const {passed, text} = await run([{build: node("")}, {first: node("")}]);
	assert.equal(passed, true);
	assert.ok(text.indexOf("passed build") < text.indexOf("passed first"));
});

test("the checks of one stage run at the same time", async () => {
	// Each waits for the file that the other writes, so one after the other would never pass.
	const directory = await mkdtemp(join(tmpdir(), "relay-overlap-"));
	const file = name => join(directory, name).replaceAll("\\", "/");
	const meet = (own, other) => node([
		`const fs = require('fs'); fs.writeFileSync('${file(own)}', '');`,
		"const end = Date.now() + 10000;",
		`const timer = setInterval(() => { if (fs.existsSync('${file(other)}')) { clearInterval(timer); }`,
		"else if (Date.now() > end) { process.exit(1); } }, 20);",
	].join(" "));
	try {
		assert.equal((await run([{first: meet("a", "b"), second: meet("b", "a")}])).passed, true);
	} finally {
		await rm(directory, {recursive: true});
	}
});

test("verify builds first and keeps every check", () => {
	assert.equal(stages.length, 2);
	assert.deepEqual(Object.keys(stages[0]), ["build", "dashboard build"]);
	assert.deepEqual(Object.keys(stages[1]), ["docs", "lint", "test", "package", "dashboard"]);
});
