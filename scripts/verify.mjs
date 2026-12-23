// The full local check. Build first, then run every check of that build at the same time.
import {spawn} from "node:child_process";
import {createWriteStream} from "node:fs";
import {mkdir, readFile, rm} from "node:fs/promises";
import {availableParallelism} from "node:os";
import {join} from "node:path";
import {finished} from "node:stream/promises";

// Browsers and Docker run beside each other, so leave most of the processor to the rest.
const workers = Math.max(1, Math.min(6, Math.floor(availableParallelism() / 4)));

// The first stage is the only one that writes what the others read.
export const stages = [
	{
		// Packing builds the plugin and its page. The package test installs this file.
		build: "pnpm pack --out dist/chat_relay.tgz",
		"dashboard build": "pnpm exec vite build --config visual/vite.config.js",
	},
	{
		docs: "node scripts/docs.mjs --check",
		lint: "pnpm run lint",
		test: "pnpm test",
		package: "node ci/package.mjs",
		dashboard: `pnpm exec playwright test --config visual/playwright.config.js --workers ${workers}`,
	},
];

async function runJob(name, command, {directory, print}) {
	const start = performance.now();
	const path = join(directory, `${name}.log`);
	const log = createWriteStream(path);
	const code = await new Promise(resolve => {
		// pnpm is a script on Windows, so it needs a shell. The commands are fixed text.
		const child = spawn(command, {shell: true, stdio: ["ignore", "pipe", "pipe"]});
		child.stdout.pipe(log, {end: false});
		child.stderr.pipe(log, {end: false});
		child.on("error", () => resolve(1));
		child.on("close", resolve);
	});
	log.end();
	await finished(log);
	const seconds = ((performance.now() - start) / 1000).toFixed(1);
	if (code === 0) {
		print(`passed ${name} (${seconds} s)`);
		return true;
	}
	const output = (await readFile(path, "utf8")).trimEnd().split("\n").slice(-60).join("\n");
	print(`FAILED ${name} (${seconds} s). Full output in ${path}\n${output}\n`);
	return false;
}

/** Each stage is a set of named commands. The next one starts only when all of them passed. */
export async function runStages(list, options) {
	// An old log would look like the result of this run.
	await rm(options.directory, {recursive: true, force: true});
	await mkdir(options.directory, {recursive: true});
	for (const stage of list) {
		const jobs = Object.entries(stage).map(([name, command]) => runJob(name, command, options));
		const results = await Promise.all(jobs);
		if (results.includes(false)) { return false; }
	}
	return true;
}

if (import.meta.main) {
	const print = line => process.stdout.write(`${line}\n`);
	const passed = await runStages(stages, {directory: "dist/verify", print});
	print(passed ? "All checks passed." : "Some checks failed.");
	process.exitCode = passed ? 0 : 1;
}
