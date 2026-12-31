import assert from "node:assert/strict";
import {exec as execCommand, execFile} from "node:child_process";
import {createHash, hash} from "node:crypto";
import {once} from "node:events";
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {promisify} from "node:util";
import {checkPublished, checkSource, discover, status} from "./finalize.mjs";
import {
	extractReleaseNotes, nextBetaVersion, nextCanaryVersion, parseStableVersion, repack, resolveStableVersion,
	stampPackageJson,
} from "./promote.mjs";
import {releaseInfo} from "./release.mjs";

// Run the actual entry point with a fetch stub in the child only. Never pass GitHub credentials.
function runChangelog(fetchStub) {
	const stub = encodeURIComponent(`globalThis.fetch = ${fetchStub};`);
	const args = ["--import", `data:text/javascript,${stub}`, "scripts/pr_to_changelog.mts"];
	return promisify(execFile)(process.execPath, args, {
		cwd: new URL("../", import.meta.url),
		encoding: "utf8",
		env: {SystemRoot: process.env.SystemRoot},
		timeout: 10000,
	});
}

test("the changelog generator reports a failed GitHub read to the calling process", async () => {
	await assert.rejects(runChangelog(async () => { throw new Error("offline fixture"); }), error => {
		assert.equal(error.code, 1);
		assert.match(error.stderr, /offline fixture/);
		assert.doesNotMatch(error.stdout, /Release Markdown|Changelog Markdown/);
		return true;
	});
});

test("the changelog generator prints both formats and exits successfully on valid input", async () => {
	const {stdout} = await runChangelog(async (url, {headers}) => {
		if (url.pathname.endsWith("/releases")) {
			return Response.json([{target_commitish: "main", tag_name: "v2.0.0", created_at: "2026-01-01T00:00:00Z"}]);
		}
		if (url.pathname.endsWith("/issues")) { return Response.json([]); }
		if (headers.Accept === "application/vnd.github.diff") {
			return new Response("", {headers: {"Content-Type": headers.Accept}});
		}
		return Response.json({total_commits: 0});
	});
	assert.match(stdout, /Github Release Markdown/);
	assert.match(stdout, /Discord \/ Changelog Markdown/);
});

const pkg = {name: "@phidias0303/chat_relay", version: "2.0.0"};
const changelog = "# Changes\r\n## v2.0.0\r\n\r\n### Fixes\r\n- Fixed\r\n## v1.0.0\r\nOlder";

test("stable tags with or without v extract only this release", () => {
	for (const tag of ["2.0.0", "v2.0.0"]) {
		assert.deepEqual(releaseInfo(pkg, tag, changelog), {channel: "latest", notes: "### Fixes\n- Fixed"});
	}
});

test("prereleases go to their own channel", () => {
	for (const channel of ["alpha", "beta", "rc"]) {
		const version = `2.0.0-${channel}.1`;
		const info = releaseInfo({...pkg, version}, `v${version}`, `## v${version}\nTest release`);
		assert.equal(info.channel, channel);
	}
});

test("reject mismatched tags, unsupported channels and malformed versions", () => {
	assert.throws(() => releaseInfo(pkg, "v1.0.0", changelog), /mismatched/);
	for (const version of ["02.0.0", "2.0", "2.0.0-rc", "2.0.0-rc.01", "2.0.0-preview.1", "2.0.0+build"]) {
		assert.throws(() => releaseInfo({...pkg, version}, version, `## v${version}\nNote`), /Invalid version/);
	}
});

test("reject a different package or missing, empty or repeated notes", () => {
	for (const change of [{name: "other"}, {private: true}]) {
		assert.throws(() => releaseInfo({...pkg, ...change}, "2.0.0", changelog), /upstream/);
	}
	for (const notes of ["## v2.0.0-rc.1\nTest", "## v2.0.0\n\n## v1.0.0\nOld", `${changelog}\n${changelog}`]) {
		assert.throws(() => releaseInfo(pkg, "2.0.0", notes), /CHANGELOG/);
	}
});

const run = {id: 42, event: "push", path: ".github/workflows/ci.yml", conclusion: "success", head_sha: "abc"};
const artifact = {name: "release-1", expired: false, workflow_run: {id: 42, head_sha: "abc"}};
const jobs = [{name: "stage", conclusion: "success"}];

test("only finalize a successful publish or staging run for the original tag", () => {
	checkSource(artifact, run, jobs, "abc");
	checkSource(artifact, run, [{name: "publish", conclusion: "success"}], "abc");
	for (const change of [{event: "pull_request"}, {path: "other.yml"}, {conclusion: "failure"}]) {
		assert.throws(() => checkSource(artifact, {...run, ...change}, jobs, "abc"), /stage job/);
	}
	for (const otherJobs of [[], [{name: "stage", conclusion: "skipped"}]]) {
		assert.throws(() => checkSource(artifact, run, otherJobs, "abc"), /stage job/);
	}
	assert.throws(() => checkSource(artifact, run, jobs, "moved"), /commit/);
	for (const change of [{name: "unit-coverage"}, {expired: true}, {workflow_run: {id: 43}}]) {
		assert.throws(() => checkSource({...artifact, ...change}, run, jobs, "abc"), /artifact/);
	}
});

const bytes = Buffer.from("tested tarball");
const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
function registry(version, channel) {
	return {
		versions: {[version]: {...pkg, version, dist: {integrity}}},
		"dist-tags": {[channel]: version},
	};
}

test("finalize only the approved version, channel and exact tarball", () => {
	const metadata = registry("2.0.0", "latest");
	checkPublished(metadata, "v2.0.0", bytes);
	checkPublished(registry("2.0.0-rc.1", "rc"), "2.0.0-rc.1", bytes);
	assert.throws(() => checkPublished(metadata, "2.1.0", bytes), /not public/);
	assert.throws(() => checkPublished(registry("2.0.0", "rc"), "2.0.0", bytes), /channel/);
	assert.throws(() => checkPublished(metadata, "2.0.0", Buffer.from("other")), /differs/);
	metadata.versions["2.0.0"].name = "another-package";
	assert.throws(() => checkPublished(metadata, "2.0.0", bytes), /not public/);
});

function upload(id, tag, runId = id) {
	return {
		...artifact,
		id,
		workflow_run: {id: runId, repository_id: 3, head_repository_id: 3, head_branch: tag},
	};
}

function fixture(artifacts, releases = []) {
	return {
		get: () => artifacts[0],
		list: path => (path === "releases" ? releases : artifacts),
		metadata: () => registry("2.0.0", "latest"),
		source: item => ({run: {...run, id: item.workflow_run.id, head_branch: item.workflow_run.head_branch}, jobs}),
	};
}

test("submission, public npm versions and GitHub drafts are independent", async () => {
	const pending = await status("v2.1.0", fixture([upload(1, "2.1.0")]));
	assert.match(pending.join("\n"), /Stage job passed.*\nNot public/);
	const published = await status("2.0.0", fixture([], [{tag_name: "v2.0.0", draft: true, html_url: "draft-url"}]));
	assert.ok(published.includes("Public on npm"));
	assert.ok(published.includes("GitHub draft draft-url"));
});

test("a scheduled scan ignores unpublished versions, existing releases, forks and unrelated artifacts", async () => {
	const fork = upload(4, "2.0.0");
	fork.workflow_run.head_repository_id = 99;
	const inputs = fixture([
		upload(1, "main"), upload(2, "v2.1.0"), {...upload(3, "2.0.0"), expired: true}, fork,
		{...upload(5, "2.0.0"), name: "unit-coverage"},
	]);
	assert.deepEqual(await discover("", inputs), []);
	const existing = fixture([upload(6, "v2.0.0")], [{tag_name: "2.0.0"}]);
	assert.deepEqual(await discover("", existing), []);
	assert.deepEqual(await discover("6", existing), []);
});

test("require a successful upstream stage and select only the newest package from a retry", async () => {
	const inputs = fixture([upload(8, "v2.0.0", 42), upload(7, "v2.0.0", 42)]);
	assert.deepEqual(await discover("", inputs), ["8"]);
	assert.deepEqual(await discover("8", inputs), ["8"]);
	await assert.rejects(discover("1,2", inputs), /numeric/);
	inputs.source = () => ({run: {...run, head_branch: "v2.0.0"}, jobs: [{name: "stage", conclusion: "skipped"}]});
	assert.deepEqual(await discover("", inputs), []);
	inputs.source = () => ({run: {...run, head_branch: "v2.0.0", event: "pull_request"}, jobs});
	assert.deepEqual(await discover("", inputs), []);
});

test("batch approval keeps an earlier stable release from replacing latest", async () => {
	const metadata = registry("2.1.0", "latest");
	Object.assign(metadata.versions, registry("2.0.0", "latest").versions);
	const inputs = fixture([upload(10, "2.0.0"), upload(11, "v2.1.0")]);
	inputs.metadata = () => metadata;
	assert.deepEqual(await discover("", inputs), ["10", "11"]);
	assert.throws(() => checkPublished(metadata, "2.0.0", bytes), /channel/);
	metadata.time = {"2.0.0": "2026-01-01T00:00:00Z", "2.1.0": "2026-01-01T00:01:00Z"};
	assert.deepEqual(checkPublished(metadata, "2.0.0", bytes), {superseded: true});
	assert.deepEqual(checkPublished(metadata, "v2.1.0", bytes), {superseded: false});
	assert.throws(() => checkPublished(metadata, "2.0.0", Buffer.from("other")), /differs/);
	metadata["dist-tags"].latest = "2.0.0";
	assert.throws(() => checkPublished(metadata, "2.1.0", bytes), /channel/);
});

test("promote helpers validate stable versions, increment beta numbers, extract notes and stamp package.json", () => {
	assert.equal(parseStableVersion("v2.3.2"), "2.3.2");
	assert.throws(() => parseStableVersion("2.3.2-beta.1"), /stable semantic version/);
	assert.equal(nextBetaVersion("2.3.2", [], []), "2.3.2-beta.1");
	assert.equal(nextBetaVersion("2.3.2", ["2.3.2-beta.1"], ["v2.3.2-beta.2"]), "2.3.2-beta.3");
	const betaNotes = extractReleaseNotes(changelog, "2.0.0-beta.1");
	assert.match(betaNotes, /Pre-release `beta` build for \*\*v2\.0\.0\*\*[\s\S]*- Fixed/);
	assert.equal(extractReleaseNotes(changelog, "2.0.0"), "### Fixes\n- Fixed");
	assert.throws(() => extractReleaseNotes(changelog, "2.9.9"), /CHANGELOG/);
	const samplePkg = '{\n\t"name": "@phidias0303/chat_relay",\n\t"version": "2.3.1"\n}\n';
	const stamped = stampPackageJson(samplePkg, "2.3.2-beta.1");
	assert.equal(JSON.parse(stamped).version, "2.3.2-beta.1");
});

test("release bumps use the highest numeric stable version from either source", () => {
	const npm = ["2.9.99", "2.10.3", "3.0.0-beta.2"];
	const tags = ["v2.10.12", "2.10.9", "v2.10.13-beta.3", "v4.0.0-rc.1", "other", "v02.11.0"];
	assert.equal(resolveStableVersion("patch", "", npm, tags), "2.10.13");
	assert.equal(resolveStableVersion("minor", "", npm, tags), "2.11.0");
	assert.equal(resolveStableVersion("major", "", npm, tags), "3.0.0");
	assert.equal(resolveStableVersion("patch", "", npm, ["v2.9.99"]), "2.10.4");
	assert.equal(resolveStableVersion("patch", "", [], ["2.1.9"]), "2.1.10");
});

test("an explicit stable version takes precedence and a check run cannot silently become a release", () => {
	assert.equal(resolveStableVersion("none", "v2.3.2"), "2.3.2");
	assert.equal(resolveStableVersion("major", "2.3.2", ["2.3.1"]), "2.3.2");
	assert.throws(() => resolveStableVersion("minor", "2.4.0-beta.1"), /stable semantic version/);
	assert.throws(() => resolveStableVersion("none", "", ["2.3.1"]), /release bump/);
	assert.throws(() => resolveStableVersion("patch", "", ["2.0.0-beta.1"]), /release_version/);
});

test("beta retries advance only the chosen stable version across npm and Git tags", () => {
	const npm = ["2.3.2-beta.10", "2.3.3-beta.99", "2.3.2-rc.15"];
	const tags = ["v2.3.2-beta.9", "2.3.2-beta.11", "v2.3.2-beta.012", "v2.3.2-beta.12.old"];
	assert.equal(nextBetaVersion("2.3.2", npm, tags), "2.3.2-beta.12");
	assert.equal(nextBetaVersion("2.3.2", npm, tags.slice(0, 1)), "2.3.2-beta.11");
	assert.equal(nextBetaVersion("2.3.2", [], ["v2.3.2-beta.9007199254740992"]), "2.3.2-beta.9007199254740993");
});

test("canaries reserve their own version and never roll back the channel on a retry", () => {
	const npm = ["0.0.0-stage", "2.3.1", "2.4.0-beta.9", "0.0.1-canary.9"];
	assert.equal(nextCanaryVersion("10", npm), "0.0.1-canary.10");
	assert.equal(nextCanaryVersion("9", npm), undefined);
	assert.equal(nextCanaryVersion("8", npm), undefined);
	for (const invalid of [undefined, "0", "01", "4.1", "12-beta.1"]) {
		assert.throws(() => nextCanaryVersion(invalid, npm), /run number/);
	}
	assert.equal(resolveStableVersion("patch", "", npm), "2.3.2");
	assert.equal(nextBetaVersion("2.3.2", npm), "2.3.2-beta.1");
	assert.throws(() => releaseInfo({...pkg, version: "0.0.1-canary.10"}, "v0.0.1-canary.10", ""), /Invalid version/);
	for (const invalid of ["2.3.2-canary.10", "0.0.0-canary.10", "0.0.1-canary.01", "0.0.1-canary.0"]) {
		assert.throws(() => stampPackageJson(JSON.stringify(pkg), invalid), /Invalid version/);
	}
});

test("npm update isolates canaries from beta and stable installs", async t => {
	const cwd = await mkdtemp(join(tmpdir(), "relay-npm-update-"));
	t.after(() => rm(cwd, {recursive: true, force: true}));
	const {name} = pkg;
	const published = ["0.0.0-stage", "2.3.1", "2.3.2-beta.1", "2.3.2-beta.2"];
	const first = nextCanaryVersion("41", published);
	const next = nextCanaryVersion("42", [...published, first]);
	const tags = {latest: "2.3.1", beta: "2.3.2-beta.2", canary: next};
	// One local registry, three aliases for the ranges npm saved when each channel was installed.
	const server = createServer((request, response) => {
		if (decodeURIComponent(request.url) !== `/${name}`) { response.writeHead(404).end(); return; }
		const versions = Object.fromEntries([...published, first, next].map(version => [
			version, {name, version, dist: {tarball: `${url}${version}.tgz`}},
		]));
		response.setHeader("Content-Type", "application/json");
		response.end(JSON.stringify({name, versions, "dist-tags": tags}));
	});
	t.after(() => server.close());
	await once(server.listen(0, "127.0.0.1"), "listening");
	const url = `http://127.0.0.1:${server.address().port}/`;
	const alias = version => `npm:${name}@^${version}`;
	const dependencies = {latest: alias("2.3.1"), beta: alias("2.3.2-beta.1"), canary: alias(first)};
	await writeFile(join(cwd, "package.json"), JSON.stringify({private: true, dependencies}));
	await promisify(execCommand)("npm update --save --package-lock-only --ignore-scripts --no-audit --no-fund", {
		cwd, timeout: 15000,
		env: {
			PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, npm_config_registry: url,
			npm_config_cache: join(cwd, "cache"), npm_config_userconfig: join(cwd, "empty.npmrc"),
		},
	});
	const {packages} = JSON.parse(await readFile(join(cwd, "package-lock.json"), "utf8"));
	for (const [channel, expected] of Object.entries(tags)) {
		assert.equal(packages[`node_modules/${channel}`].version, expected, channel);
		assert.equal(packages[""].dependencies[channel], alias(expected), channel);
	}
});

// Exercise the actual publisher input and outputs in a clean checkout with no release notes or credentials.
async function prepareCanary(root, candidate, digest) {
	const exec = promisify(execFile);
	const cwd = join(root, "checkout");
	await mkdir(join(cwd, "candidate"), {recursive: true});
	await writeFile(join(cwd, "candidate/chat_relay.tgz"), candidate);
	const output = join(cwd, "output");
	const env = {
		PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: root, TMPDIR: root,
		GITHUB_RUN_NUMBER: "42", GITHUB_OUTPUT: output, CANDIDATE_SHA512: digest,
	};
	await exec("git", ["init", "--quiet"], {cwd, env});
	const stub = encodeURIComponent('globalThis.fetch = async () => Response.json({versions: {"2.0.0": {}}})');
	await exec(process.execPath, [
		"--import", `data:text/javascript,${stub}`, join(import.meta.dirname, "promote.mjs"), "canary",
	], {cwd, env});
	assert.equal(await readFile(output, "utf8"), "version=0.0.1-canary.42\n");
	assert.deepEqual(await readdir(join(cwd, "dist")), ["chat_relay.tgz"]);
	assert.equal((await exec("git", ["tag", "--list"], {cwd, env})).stdout, "");
	return readFile(join(cwd, "dist/chat_relay.tgz"));
}

test("canary, beta and stable preserve every file hash except the exact manifest version edit", async t => {
	const root = await mkdtemp(join(tmpdir(), "relay-promotion-test-"));
	t.after(() => rm(root, {recursive: true, force: true}));
	const files = new Map([
		["package/package.json", Buffer.from(`${JSON.stringify({...pkg, description: "2.0.0"}, null, "\t")}\n`)],
		["package/module/events.lua", Buffer.from("-- 2.0.0\n")],
		["package/dist/binary", Buffer.from([0, 255, 128, 10, 13, 0])],
	]);
	for (const dir of ["package/module", "package/dist"]) { await mkdir(join(root, dir), {recursive: true}); }
	for (const [name, data] of files) { await writeFile(join(root, name), data); }
	const tar = async (...args) => (await promisify(execFile)("tar", args, {encoding: "buffer"})).stdout;
	const pack = () => tar("-czf", "-", "-C", root, ...files.keys());
	const candidate = await pack();
	const digest = hash("sha512", candidate);
	const version = "2.1.0-beta.3";
	const beta = await repack(candidate, digest, version);
	const metadata = registry(version, "beta");
	const published = metadata.versions[version].dist;
	published.integrity = `sha512-${hash("sha512", beta, "base64")}`;
	const reference = {version, metadata, bytes: beta};
	const stable = await repack(candidate, digest, "2.1.0", reference);
	const canary = await prepareCanary(root, candidate, digest);
	for (const [target, input] of [["0.0.1-canary.42", canary], [version, beta], ["2.1.0", stable]]) {
		const archive = join(root, `${target}.tgz`);
		await writeFile(archive, input);
		const paths = (await tar("-tzf", archive)).toString().trimEnd().split(/\r?\n/);
		assert.deepEqual(paths.sort(), [...files.keys()].sort());
		for (const [path, original] of files) {
			const contents = await tar("-xOzf", archive, path);
			if (path === "package/package.json") {
				const expected = original.toString().replace('"version": "2.0.0"', `"version": "${target}"`);
				assert.equal(contents.toString(), expected);
			} else {
				assert.equal(hash("sha512", contents), hash("sha512", original), path);
			}
		}
	}
	await writeFile(join(root, "package/dist/binary"), "tampered");
	const changed = await pack();
	await assert.rejects(repack(changed, digest, "0.0.1-canary.42"), /SHA-512 mismatch/);
	await assert.rejects(repack(candidate, digest, "2.0.1", {...reference, version: "0.0.1-canary.42", bytes: canary}),
		/approved beta/);
	await assert.rejects(repack(changed, digest, version), /SHA-512 mismatch/);
	await assert.rejects(repack(candidate, digest, "2.1.0"), /approved beta/);
	await assert.rejects(repack(candidate, digest, "2.2.0", reference), /approved beta/);
	await assert.rejects(repack(candidate, digest, "2.1.0", {...reference, bytes: changed}), /differs/);
	// Even a valid archive with a matching new digest must match the beta's actual files.
	await assert.rejects(repack(changed, hash("sha512", changed), "2.1.0", reference), /files differ/);
});

async function workflowJobs() {
	const ci = await readFile(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
	return name => {
		const section = ci.replaceAll("\r\n", "\n").split(`\n  ${name}:\n`)[1];
		assert.ok(section, `Missing workflow job ${name}`);
		return section.split(/\n  [\w-]+:\n/)[0];
	};
}

test("CI tests a single candidate and no publisher rebuilds it", async () => {
	const job = await workflowJobs();
	const candidate = job("package");
	assert.match(candidate, /release-version: \$\{\{ steps\.release\.outputs\.version \}\}/);
	assert.equal(candidate.match(/pnpm pack /g)?.length, 1);
	assert.equal(candidate.match(/pnpm run build/g)?.length, 1);
	assert.match(candidate, /pnpm install --frozen-lockfile --ignore-scripts/);
	assert.match(candidate, /pnpm pack --ignore-scripts/);
	assert.doesNotMatch(candidate, /pnpm run test:(game|package)/);
	assert.match(candidate, /pnpm pack .*chat_relay\.tgz[\s\S]*node ci\/package\.mjs/);
	assert.match(candidate, /node ci\/package\.mjs[\s\S]*node ci\/game\/test\.mjs/);
	assert.match(candidate, /node ci\/game\/test\.mjs[\s\S]*sha512sum --check[\s\S]*id: packed/);
	for (const mode of ["canary", "beta", "production"]) {
		const publish = job(`publish-${mode}`);
		if (mode !== "canary") {
			assert.match(publish, /BASE_VERSION: \$\{\{ needs\.package\.outputs\.release-version \}\}/);
		}
		assert.doesNotMatch(publish, /inputs\.release_(?:version|bump)/);
		assert.doesNotMatch(publish, /pnpm|npm (?:ci|install|pack)|test:game|test:package/);
		assert.match(publish, /artifact-ids: \$\{\{ needs\.package\.outputs\.artifact-id \}\}/);
		assert.match(publish, /needs\.package\.outputs\.sha512/);
		assert.ok(publish.includes(`node ci/promote.mjs ${mode}`));
		assert.match(publish, /npm publish \.\/dist\/chat_relay\.tgz --ignore-scripts/);
	}
	assert.match(job("publish-production"), /needs\.publish-beta\.outputs\.artifact-id/);
});

test("only a green enabled upstream main push publishes a canary, with no GitHub writes", async () => {
	const job = await workflowJobs();
	const canary = job("publish-canary");
	assert.match(canary, /needs: \[lua, test, package, visual, codecov\]/);
	for (const guard of ["github.event_name == 'push'", "github.ref == 'refs/heads/main'",
		"github.repository == 'PHIDIAS0303/chat_relay'", "vars.CHAT_RELAY_PUBLISH == 'true'"]) {
		assert.ok(canary.split("runs-on:")[0].includes(guard), guard);
		assert.ok(job("package").split("node ci/game/test.mjs")[0].includes(guard), guard);
	}
	assert.match(job("package"), /steps\.game\.outcome == 'success'[\s\S]*id: packed/);
	assert.match(canary, /environment: npm-publish/);
	assert.match(canary, /permissions:\s+contents: read\s+id-token: write\s+steps:/);
	assert.match(canary, /persist-credentials: false/);
	assert.match(canary, /if: steps\.meta\.outputs\.version != ''/);
	assert.match(canary, /npm publish .*--provenance --tag canary/);
	assert.doesNotMatch(canary, /git (?:tag|push)|gh release|GH_TOKEN|release-notes|contents: write/);
	for (const approval of ["approve-beta", "approve-production"]) {
		assert.match(job(approval), /if:\s+(?:>-\s+)?github\.event_name == 'workflow_dispatch'/);
	}
});

test("ci.yml enforces two-button beta -> production promotion with no direct tag-push publish bypass", async () => {
	const ci = await readFile(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
	assert.match(ci, /release_bump:\s+type: choice\s+default: none\s+options: \[none, patch, minor, major\]/);
	// A bump and an explicit version can select the same release. Only checks get a separate group.
	assert.match(ci.split("cancel-in-progress:")[0], /&& 'release' \|\| 'check'/);
	assert.match(ci, /cancel-in-progress:\s+>-\s+\$\{\{ github\.event_name != 'push' &&/);
	assert.match(ci, /approve-beta:[\s\S]*needs\.package\.outputs\.release-version != ''/);
	assert.doesNotMatch(ci, /^\s+tags:/m);
	assert.doesNotMatch(ci, /^  publish:/m);
	assert.match(ci, /approve-beta:[\s\S]*environment:\s+beta/);
	assert.match(ci, /publish-beta:[\s\S]*needs:\s*\[approve-beta, package\][\s\S]*environment:\s+npm-publish/);
	assert.match(ci, /approve-production:[\s\S]*needs:\s*\[publish-beta\][\s\S]*environment:\s+production/);
	assert.match(ci, /publish-production:[\s\S]*needs:\s*\[approve-production, package, publish-beta\]/);
	assert.match(ci, /publish-production:[\s\S]*environment:\s+npm-publish/);
});
