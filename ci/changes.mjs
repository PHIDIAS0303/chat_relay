// Which checks a pull request needs, and whether the ones that ran were enough. See the jobs changes and required.
import {execFile} from "node:child_process";
import {appendFile} from "node:fs/promises";
import {promisify} from "node:util";

const PROSE = [
	/^docs\//, /^(?:README|AGENTS)\.md$/, /^LICENSE$/, /^codecov\.yml$/,
	/^\.github\/(?:ISSUE_TEMPLATE\/|CODEOWNERS$|dependabot\.yml$|pull_request_template\.md$)/,
];
// What each filtered job never reads. A file that is not listed here runs the job.
const UNREAD = {
	// The packed save module runs test/*.lua.
	package: [...PROSE, /^visual\//, /^test\/.*\.(?:ts|mts|mjs|json)$/, /^vitest\.config\.js$/],
	// The dashboard's sample icons are in test/fixtures.
	visual: [...PROSE, /^CHANGELOG\.md$/, /^module\//, /^test\/(?!fixtures\/)/, /^vitest\.config\.js$/],
};

/** Whether each filtered job has to run for these files. Without any, something is wrong, so everything runs. */
export function jobsFor(files) {
	return Object.fromEntries(Object.entries(UNREAD).map(([job, unread]) => (
		[job, !files.length || files.some(file => !unread.some(pattern => pattern.test(file)))]
	)));
}

/** The jobs that stand in the way of a merge. Only a job that the filter left out may be skipped. */
export function unmet(needs) {
	const {result: filtered, outputs} = needs.changes;
	return Object.entries(needs).filter(([job, {result}]) => (
		result !== "success" && !(result === "skipped" && filtered === "success" && outputs[job] === "false")
	)).map(([job, {result}]) => `${job}: ${result}`);
}

/** A pull request is checked out as its merge into the base, so the first parent is the base. */
async function changedFiles() {
	const args = ["diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD"];
	const {stdout} = await promisify(execFile)("git", args);
	return stdout.split("\0").filter(Boolean);
}

if (import.meta.main) {
	if (process.argv[2] === "--required") {
		const problems = unmet(JSON.parse(process.env.NEEDS));
		process.stdout.write(`${problems.join("\n") || "Every required check passed."}\n`);
		process.exitCode = problems.length ? 1 : 0;
	} else {
		const jobs = jobsFor(process.env.GITHUB_EVENT_NAME === "pull_request" ? await changedFiles() : []);
		const lines = Object.entries(jobs).map(([job, runs]) => `${job}=${runs}\n`).join("");
		process.stdout.write(lines);
		await appendFile(process.env.GITHUB_OUTPUT, lines);
	}
}
