import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {checkPublished, checkSource} from "./finalize.mjs";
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
