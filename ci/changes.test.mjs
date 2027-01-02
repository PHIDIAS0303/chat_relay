import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {promisify} from "node:util";
import {jobsFor, unmet} from "./changes.mjs";

const all = {package: true, visual: true};

test("a pull request that only edits prose needs neither Docker nor a browser", () => {
	const files = ["docs/cli.md", "docs/images/web-dashboard.png", "README.md", ".github/CODEOWNERS"];
	assert.deepEqual(jobsFor(files), {package: false, visual: false});
});

test("one file that a job reads is enough to run it", () => {
	for (const [file, expected] of [
		["lib/settings.ts", all], ["package.json", all], ["pnpm-lock.yaml", all], [".github/workflows/ci.yml", all],
		["module/events.lua", {package: true, visual: false}],
		["test/player-events.lua", {package: true, visual: false}],
		["CHANGELOG.md", {package: true, visual: false}],
		["visual/templates.spec.js", {package: false, visual: true}],
		["test/fixtures/chat-relay-v1.json", {package: false, visual: true}],
		["test/relay/chat.test.ts", {package: false, visual: false}],
	]) {
		assert.deepEqual(jobsFor(["docs/cli.md", file]), expected, file);
	}
});

test("a file that nobody thought of runs everything, and so does an empty list", () => {
	assert.deepEqual(jobsFor(["tools/new.toml"]), all);
	assert.deepEqual(jobsFor([]), all);
});

const needs = (results, outputs = {package: "true", visual: "true"}) => ({
	changes: {result: "success", outputs},
	...Object.fromEntries(Object.entries({
		lua: "success", test: "success", package: "success", visual: "success", ...results,
	}).map(([job, result]) => [job, {result, outputs: {}}])),
});

test("a merge needs every check, except one that the changed files left out", () => {
	assert.deepEqual(unmet(needs({})), []);
	const prose = {package: "false", visual: "false"};
	assert.deepEqual(unmet(needs({package: "skipped", visual: "skipped"}, prose)), []);
	assert.deepEqual(unmet(needs({package: "failure"}, prose)), ["package: failure"]);
	for (const result of ["failure", "cancelled", "skipped"]) {
		for (const job of ["lua", "test", "package", "visual"]) {
			assert.deepEqual(unmet(needs({[job]: result})), [`${job}: ${result}`]);
		}
	}
});

test("checks that were skipped because the filter itself failed do not count as passed", () => {
	const broken = {...needs({package: "skipped", visual: "skipped"}), changes: {result: "failure", outputs: {}}};
	assert.deepEqual(unmet(broken), ["changes: failure", "package: skipped", "visual: skipped"]);
});

function run(args, env) {
	return promisify(execFile)(process.execPath, [join(import.meta.dirname, "changes.mjs"), ...args], {
		env: {SystemRoot: process.env.SystemRoot, ...env},
	});
}

test("main and manual runs always select every job", async t => {
	const directory = await mkdtemp(join(tmpdir(), "relay-changes-"));
	t.after(() => rm(directory, {recursive: true}));
	for (const event of ["push", "workflow_dispatch"]) {
		const output = join(directory, event);
		await run([], {GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output});
		assert.equal(await readFile(output, "utf8"), "package=true\nvisual=true\n");
	}
});

test("the required check exits with an error and names what is missing", async () => {
	await run(["--required"], {NEEDS: JSON.stringify(needs({}))});
	await assert.rejects(run(["--required"], {NEEDS: JSON.stringify(needs({test: "cancelled"}))}), error => {
		assert.equal(error.code, 1);
		assert.match(error.stdout, /test: cancelled/);
		return true;
	});
});
