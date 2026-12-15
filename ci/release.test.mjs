import assert from "node:assert/strict";
import {test} from "node:test";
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
