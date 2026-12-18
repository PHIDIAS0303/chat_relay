import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {checkPublished, checkSource, discover, status} from "./finalize.mjs";
import {releaseInfo} from "./release.mjs";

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

test("only finalize a successful staging run for the original tag", () => {
	checkSource(artifact, run, jobs, "abc");
	for (const change of [{event: "workflow_dispatch"}, {path: "other.yml"}, {conclusion: "failure"}]) {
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
