import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {runStages} from "../scripts/verify.mjs";

const node = code => `node -e "${code}"`;

async function run(stages) {
	const directory = await mkdtemp(join(tmpdir(), "relay-verify-"));
	const lines = [];
	try {
		const passed = await runStages(stages, {directory, print: line => lines.push(line)});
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
	const {passed, text} = await run([{build: node("process.exit(1)")}, {first: node("")}]);
	assert.equal(passed, false);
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
