import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {hash} from "node:crypto";
import {appendFile, mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {promisify} from "node:util";
import {checkPublished} from "./finalize.mjs";
import {packageName, parseReleaseTag} from "./release.mjs";

const exec = promisify(execFile);
const stableVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

export function parseStableVersion(raw) {
	const version = String(raw ?? "").trim().replace(/^v/, "");
	if (!stableVersion.test(version)) {
		throw new Error(`Expected a stable semantic version like 2.3.2, got ${JSON.stringify(raw)}`);
	}
	return version;
}

function knownVersions(publishedVersions, existingTags) {
	return [...publishedVersions, ...existingTags.map(tag => tag.replace(/^v/, ""))];
}

export function resolveStableVersion(bump, override, publishedVersions = [], existingTags = []) {
	if (override) { return parseStableVersion(override); }
	if (!["patch", "minor", "major"].includes(bump)) {
		throw new Error("Expected a patch, minor or major release bump");
	}
	const latest = knownVersions(publishedVersions, existingTags)
		.filter(version => stableVersion.test(version))
		.sort(new Intl.Collator("en", {numeric: true}).compare).at(-1);
	if (!latest) { throw new Error("No stable version found on npm or Git. Set release_version explicitly."); }
	const [major, minor, patch] = latest.split(".").map(BigInt);
	if (bump === "major") { return `${major + 1n}.0.0`; }
	if (bump === "minor") { return `${major}.${minor + 1n}.0`; }
	return `${major}.${minor}.${patch + 1n}`;
}

export function nextBetaVersion(baseVersion, publishedVersions = [], existingTags = []) {
	const base = parseStableVersion(baseVersion);
	const prefix = `${base}-beta.`;
	let max = 0n;
	for (const entry of knownVersions(publishedVersions, existingTags)) {
		if (!entry.startsWith(prefix)) { continue; }
		const rest = entry.slice(prefix.length);
		if (/^[1-9]\d*$/.test(rest)) {
			const number = BigInt(rest);
			if (number > max) { max = number; }
		}
	}
	return `${base}-beta.${max + 1n}`;
}

// A canary on the next patch outranks beta in npm's saved caret range.
// Reserve a separate version below our releases. 0.0.0 already has a stage build.
const canaryPrefix = "0.0.1-canary.";
const runNumber = /^[1-9]\d*$/;

function canaryRun(version) {
	if (!version.startsWith(canaryPrefix)) { return 0n; }
	const run = version.slice(canaryPrefix.length);
	return runNumber.test(run) ? BigInt(run) : 0n;
}

export function nextCanaryVersion(run, publishedVersions) {
	assert.match(run ?? "", runNumber, "Expected a positive workflow run number");
	const number = BigInt(run);
	// GitHub retries keep their run number. Never move the canary tag backwards.
	if (publishedVersions.some(version => canaryRun(version) >= number)) { return; }
	return canaryPrefix + run;
}

function packageChannel(version) {
	return canaryRun(version) ? "canary" : parseReleaseTag(version).channel;
}

export function extractReleaseNotes(changelog, version) {
	const {version: parsed, channel} = parseReleaseTag(version);
	const base = parsed.replace(/-(?:alpha|beta|rc)\.\d+$/, "");
	const sections = changelog.replaceAll("\r\n", "\n").split(/^## /m).slice(1);
	const findSection = target => {
		const heading = `v${target}\n`;
		const matches = sections.filter(s => s.startsWith(heading));
		if (matches.length > 1) {
			throw new Error(`Expected one CHANGELOG.md section for v${target}, found ${matches.length}`);
		}
		return matches[0]?.slice(heading.length).trim() || "";
	};
	const exact = findSection(parsed);
	if (exact) {
		return exact;
	}
	if (channel !== "latest") {
		const baseNotes = findSection(base);
		if (baseNotes) {
			return `Pre-release \`${channel}\` build for **v${base}**.\n\n${baseNotes}`;
		}
	}
	const fallback = channel !== "latest" ? ` or v${base}` : "";
	throw new Error(`Expected a nonempty CHANGELOG.md section for v${parsed}${fallback}`);
}

export function stampPackageJson(text, version) {
	packageChannel(version);
	const updated = text.replace(/("version"\s*:\s*")([^"]+)(")/, `$1${version}$3`);
	if (updated === text && JSON.parse(text).version !== version) {
		throw new Error("Could not update version field in package.json");
	}
	return updated;
}

const manifest = "package/package.json";

// Only extract regular files under package/. Do not let tar follow links,
// overwrite duplicate entries or interpret a file name as an option.
async function unpack(bytes, directory) {
	const archive = `${directory}.tgz`;
	await writeFile(archive, bytes);
	const list = async flags => (await exec("tar", [flags, archive])).stdout.trimEnd().split(/\r?\n/);
	const paths = await list("-tzf");
	const details = await list("-tvzf");
	assert.equal(paths.length, details.length);
	assert.equal(new Set(paths).size, paths.length, "Duplicate tar entry");
	for (const [i, path] of paths.entries()) {
		assert.ok(details[i].startsWith("-") && /^package\/[\w./-]+$/.test(path)
			&& !path.split("/").some(part => !part || part === "." || part === ".."), `Unsafe tar entry: ${path}`);
	}
	assert.ok(paths.includes(manifest), "Missing package.json");
	await mkdir(directory);
	await exec("tar", ["-xzf", archive, "-C", directory]);
	const files = new Map();
	for (const path of paths) {
		const contents = await readFile(join(directory, path));
		files.set(path, hash("sha512", contents));
	}
	const text = await readFile(join(directory, manifest), "utf8");
	return {paths, files, text};
}

// Compare the contents of the actual archives, including the exact expected
// package.json bytes. Compression and tar headers may differ across runners.
function verifyFiles(source, stamped, version) {
	const expected = new Map(source.files);
	expected.set(manifest, hash("sha512", stampPackageJson(source.text, version)));
	assert.deepEqual(stamped.files, expected, "Release files differ from the verified candidate");
}

export async function repack(candidate, sha512, version, beta) {
	assert.equal(hash("sha512", candidate), sha512, "Candidate SHA-512 mismatch");
	const channel = packageChannel(version);
	assert.ok(["canary", "beta", "latest"].includes(channel), "Unsupported release channel");
	const work = await mkdtemp(join(tmpdir(), "chat-relay-repack-"));
	try {
		const directory = join(work, "source");
		const source = await unpack(candidate, directory);
		const pkg = JSON.parse(source.text);
		assert.ok(pkg.name === packageName && !pkg.private, "Expected the public Chat Relay package");
		if (channel === "latest") {
			assert.ok(beta?.version?.startsWith(`${version}-beta.`)
				&& parseReleaseTag(beta.version).channel === "beta", "Expected the approved beta for this version");
			checkPublished(beta.metadata, beta.version, beta.bytes);
			verifyFiles(source, await unpack(beta.bytes, join(work, "beta")), beta.version);
		}
		const text = stampPackageJson(source.text, version);
		assert.deepEqual(JSON.parse(text), {...pkg, version}, "Only the package version may change");
		await writeFile(join(directory, manifest), text);
		const {stdout: result} = await exec("tar", ["-czf", "-", "-C", directory, ...source.paths], {
			encoding: "buffer", maxBuffer: 32 * 1024 * 1024,
		});
		verifyFiles(source, await unpack(result, join(work, "result")), version);
		return result;
	} finally {
		await rm(work, {recursive: true, force: true});
	}
}

async function fetchMetadata() {
	const res = await fetch(`https://registry.npmjs.org/${packageName.replace("/", "%2F")}`, {
		signal: AbortSignal.timeout(15000), headers: {"Cache-Control": "no-cache"},
	});
	if (res.status === 404) { return {versions: {}}; }
	if (!res.ok) { throw new Error(`npm registry returned HTTP ${res.status}`); }
	return res.json();
}

async function listGitTags() {
	const {stdout} = await exec("git", ["tag", "--list"]);
	return stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

async function writePackage(version, beta) {
	const candidate = await readFile("candidate/chat_relay.tgz");
	const result = await repack(candidate, process.env.CANDIDATE_SHA512, version, beta);
	await mkdir("dist", {recursive: true});
	await writeFile("dist/chat_relay.tgz", result, {flag: "wx"});
}

async function main() {
	const [mode, rawBase, bump] = process.argv.slice(2);
	const metadata = await fetchMetadata();
	const npmVersions = Object.keys(metadata.versions);
	if (mode === "canary") {
		const version = nextCanaryVersion(process.env.GITHUB_RUN_NUMBER, npmVersions);
		if (!version) {
			process.stdout.write("This run or a newer canary is already published. Skipping publication.\n");
			return;
		}
		await writePackage(version);
		if (process.env.GITHUB_OUTPUT) { await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\n`); }
		process.stdout.write(`Prepared ${packageName}@${version} for canary\n`);
		return;
	}

	const tags = await listGitTags();
	const changelog = await readFile("CHANGELOG.md", "utf8");
	const base = mode === "candidate"
		? resolveStableVersion(bump, rawBase, npmVersions, tags) : parseStableVersion(rawBase);
	if (npmVersions.includes(base)) {
		throw new Error(`${packageName}@${base} is already published on npm`);
	}
	if (tags.includes(base) || tags.includes(`v${base}`)) {
		throw new Error(`A Git tag already exists for ${base}`);
	}
	if (mode === "candidate") {
		await writeFile("dist/release-notes.md", `${extractReleaseNotes(changelog, base)}\n`);
		if (process.env.GITHUB_OUTPUT) { await appendFile(process.env.GITHUB_OUTPUT, `version=${base}\n`); }
		process.stdout.write(`Selected ${packageName}@${base} for beta and production\n`);
		return;
	}

	let version;
	let channel;
	let beta;
	if (mode === "beta") {
		version = nextBetaVersion(base, npmVersions, tags);
		channel = "beta";
	} else if (mode === "production") {
		version = base;
		channel = "latest";
		beta = {metadata, version: process.env.BETA_VERSION, bytes: await readFile("beta/chat_relay.tgz")};
	} else {
		throw new Error("Usage: node ci/promote.mjs canary | <candidate|beta|production> <X.Y.Z> [patch|minor|major]");
	}

	const notes = extractReleaseNotes(changelog, version);
	await writePackage(version, beta);
	await writeFile("dist/release-notes.md", `${notes}\n`);

	const tag = `v${version}`;
	if (process.env.GITHUB_OUTPUT) {
		await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\ntag=${tag}\nchannel=${channel}\n`);
	}
	process.stdout.write(`Prepared ${packageName}@${version} (${channel}, tag ${tag})\n`);
}

if (import.meta.main) { await main(); }
