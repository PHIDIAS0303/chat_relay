import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdir, mkdtemp, realpath, rm} from "node:fs/promises";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import {delimiter, dirname, join, resolve} from "node:path";
import {parseArgs, promisify} from "node:util";
import {captureTools, record} from "./capture.mjs";
import {render} from "./edit.mjs";
import {review} from "./review.mjs";

const exec = promisify(execFile);

// Record committed code from local history. Ignore working files, .env and stale dist assets.
export async function revisionOf(ref = "HEAD") {
	assert.match(ref, /^(HEAD|[a-f0-9]{7,40})$/, "Use HEAD or a local commit SHA");
	const git = async (...args) => (await exec("git", args, {windowsHide: true})).stdout.trim();
	const revision = await git("rev-parse", "--verify", `${ref}^{commit}`);
	await git("merge-base", "--is-ancestor", revision, "HEAD");
	return revision;
}

// pnpm adds the caller's tools to PATH. Let the archive's pnpm supply its own.
export function buildEnvironment(parent = process.env) {
	const env = {...parent};
	for (const [key, value] of Object.entries(parent)) {
		if (key.toUpperCase() === "NODE_PATH") { delete env[key]; }
		if (key.toUpperCase() === "PATH") {
			env[key] = value.split(delimiter)
				.filter(dir => !/(^|[\\/])node_modules[\\/]\.bin[\\/]*"?$/i.test(dir))
				.join(delimiter);
		}
	}
	return env;
}

async function withBuild(revision, build, run) {
	const pnpm = process.env.npm_execpath;
	assert(pnpm, "Run the demo with pnpm run demo");
	const parent = await realpath(tmpdir());
	const work = await mkdtemp(join(parent, "plugin-demo-"));
	const source = join(work, "source");
	try {
		await mkdir(source);
		const archive = join(work, "source.tar");
		await exec("git", ["archive", "--format=tar", "--output", archive, revision]);
		await exec("tar", ["-xf", archive, "-C", source]);
		const command = args => {
			const [bin, ...rest] = /\.[cm]?js$/.test(pnpm) ? [process.execPath, pnpm] : [pnpm];
			return exec(bin, [...rest, ...args], {cwd: source, env: buildEnvironment(), windowsHide: true});
		};
		await command(["install", "--frozen-lockfile", "--offline", "--ignore-scripts"]);
		await command(build);
		await run(source);
	} finally {
		assert.equal(dirname(await realpath(work)), parent);
		await rm(work, {recursive: true, force: true, maxRetries: 4});
	}
}

export async function runDemo({title, build, run}, dir, revision) {
	// Loading Playwright from two checkouts in one process fails. Let the caller own it.
	const {chromium} = createRequire(resolve("package.json"))("@playwright/test");
	const {startCapture, cirro} = await captureTools();
	const browser = await chromium.launch({chromiumSandbox: true, args: ["--force-device-scale-factor=1.5"]});
	try {
		let result;
		await withBuild(revision, build, async source => {
			await run({browser, source, async film(page, actions) {
				result = await record(startCapture, page, dir, title, actions);
			}});
		});
		assert(result, "The scenario did not record a verified outcome");
		process.stdout.write(`${result}\n`);
		const plan = await render(cirro, dir);
		await review(browser, dir, {title, revision, result}, plan);
		process.stdout.write(`Local review ${join(dir, "review.html")}\n`);
	} finally {
		await browser.close();
	}
}

export async function main(scenarios, args) {
	const {positionals, values} = parseArgs({args, allowPositionals: true,
		options: {ref: {type: "string"}, help: {type: "boolean"}}});
	const usage = `pnpm run demo <${Object.keys(scenarios).join("|")}> [--ref local-commit]`;
	if (values.help) { return process.stdout.write(`${usage}\n`); }
	const [name] = positionals;
	assert(positionals.length === 1 && Object.hasOwn(scenarios, name) && /^[a-z0-9-]+$/.test(name), usage);
	const revision = await revisionOf(values.ref);
	const base = resolve("dist/demos");
	await mkdir(base, {recursive: true});
	const dir = await mkdtemp(join(base, `${name}-${revision.slice(0, 8)}-`));
	process.stdout.write(`Recording ${revision} in ${dir}\n`);
	await runDemo(scenarios[name], dir, revision);
}

if (import.meta.main) {
	const {demos} = await import("./chat-relay.mjs");
	await main(demos, process.argv.slice(2));
}
