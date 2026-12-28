// These tests need no browser, Capture installation, credentials or network.
import assert from "node:assert/strict";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import {delimiter, join} from "node:path";
import {test} from "node:test";
import {record, saveJson} from "../scripts/demo/capture.mjs";
import {screenplay} from "../scripts/demo/edit.mjs";
import {evidence, review} from "../scripts/demo/review.mjs";
import {share} from "../scripts/demo/share.mjs";

const video = Buffer.from("1a45dfa3123456", "hex");
const story = {title: "Example <title>", revision: "a".repeat(40), result: "Verified the draft."};

async function fixture(t) {
	const dir = await mkdtemp(join(tmpdir(), "demo-test-"));
	t.after(() => rm(dir, {recursive: true, force: true}));
	await writeFile(join(dir, "demo.webm"), video);
	return dir;
}

test("another plugin can import the runner without loading Chat Relay or a second Playwright", async () => {
	const local = createRequire(import.meta.url);
	const {main, revisionOf} = await import("../scripts/demo/run.mjs");
	assert.equal(local.cache[local.resolve("@playwright/test")], undefined);
	await assert.rejects(main({sample: {}}, ["sample", "--approve", "anything"]), /Unknown option/);
	await assert.rejects(main({sample: {}}, ["sample", "--url", "http:\/\/localhost:8080"]), /Unknown option/);
	await assert.rejects(revisionOf("upstream/another-branch"), /local commit/);
});

test("the archive cannot borrow build tools or modules from the caller", async () => {
	const {buildEnvironment} = await import("../scripts/demo/run.mjs");
	const dirs = ["tools", "checkout/node_modules/.bin/", "workspace\\node_modules\\.bin", "sys"];
	for (const key of ["PATH", "Path"]) {
		const env = {[key]: dirs.join(delimiter), NODE_PATH: "checkout/node_modules", other: "kept"};
		assert.deepEqual(buildEnvironment(env), {[key]: ["tools", "sys"].join(delimiter), other: "kept"});
		assert.equal(env[key], dirs.join(delimiter));
	}
});

test("the notification walkthrough detects controller and per-instance saves", async () => {
	const {settingsWrites} = await import("../scripts/demo/chat-relay.mjs");
	assert.deepEqual(settingsWrites({}), []);
	for (const key of ["controllerWrites", "instanceWrites", "savedInstances"]) {
		assert.deepEqual(settingsWrites({[key]: {}}), [key]);
	}
});

test("map cues and input with compositor time and actual pixels even when device scale disagrees", () => {
	const click = {type: "click", source_ms: 405, position: {x: 150, y: 300}, button: "left"};
	const encoded = {recording: {dimensions: {width: 1440, height: 1080}, events: [click]},
		capture: {origin_epoch_seconds: 100.25}};
	const info = {width: 1440, height: 1080, duration_ms: 4200, fps: 30};
	const viewport = {width: 960, height: 720, dpr: 1};
	const box = {x: 100, y: 200, width: 80, height: 40};
	const cues = [
		{at: 100300, text: "Start"}, {at: 102250, text: "Result", box, highlight: true, cover: true, zoom: 1.4},
	];
	const input = [
		{at: 100500, type: "scroll", x: 100, y: 200}, {at: 101250, type: "typing", display: {mode: "protected"}},
	];
	const {recording, edit} = screenplay(encoded, info, viewport, {cues, input});
	assert.deepEqual(recording.events, [
		{source_ms: 250, type: "scroll", position: click.position}, click,
		{source_ms: 1000, type: "typing", display: {mode: "protected"}},
	]);
	assert.deepEqual(edit.cover, {at_ms: 3100});
	assert.deepEqual(edit.camera.at(-1), {at_ms: 2000, center: {x: 210, y: 330}, zoom: 1.4});
	assert.deepEqual(edit.highlights[0].rect, {x: 144, y: 294, width: 132, height: 72});
	assert.throws(() => screenplay(encoded, info, viewport, {cues: cues.slice(0, 1), input}), /cover/);
	encoded.recording.events = [];
	assert.throws(() => screenplay(encoded, info, viewport, {cues, input}), /click/);
});

test("a failed walkthrough stops capture and leaves no reviewable evidence", async t => {
	const dir = await fixture(t);
	const page = {mouse: {move() {}}, evaluateHandle: () => ({evaluate: () => []})};
	const stops = [];
	const start = () => ({stop: (...args) => stops.push(args)});
	await assert.rejects(record(start, page, dir, "Example", () => { throw new Error("stale"); }), /stale/);
	assert.deepEqual(stops, [["Example", "Incomplete"]]);
	await assert.rejects(readFile(join(dir, "evidence.json")), {code: "ENOENT"});
});

test("review requires a complete moving video and escapes text in its offline page", async t => {
	const dir = await fixture(t);
	const checked = {distinct: 1, width: 1440, height: 1080, duration: 4};
	const page = {route() {}, evaluate: () => checked, close() {}};
	const browser = {newPage: () => page};
	const plan = {edit: {clips: [{end_ms: 4000}], captions: []}, render: {width: 1440}};
	await assert.rejects(review(browser, dir, story, plan), /frozen/);
	checked.distinct = 5;
	checked.duration = 3;
	await assert.rejects(review(browser, dir, story, plan), /Incomplete playback/);
	await assert.rejects(readFile(join(dir, "evidence.json")), {code: "ENOENT"});
	checked.duration = 4;
	await review(browser, dir, story, plan);
	const html = await readFile(join(dir, "review.html"), "utf8");
	assert.match(html, /Example &lt;title&gt;/);
	assert.match(html, /<video src="demo.webm" controls/);
	assert.doesNotMatch(html, /https?:|<script/i);
});

async function sharing(t) {
	const dir = await fixture(t);
	const meta = evidence(story, video);
	await saveJson(join(dir, "evidence.json"), meta);
	const calls = [];
	const repo = "owner/plugin";
	const options = {repo, receipts: join(dir, "receipts"), run(args) { calls.push(args); }};
	const args = [dir, "--pr", "95"];
	const preview = await share(args, options);
	assert.equal(calls.length, 0);
	assert.match(preview, /Verified the draft/);
	const approve = ["--approve", preview.split(" ").at(-1)];
	return {dir, meta, options, args, approve, calls, repo};
}

test("preview is offline and approval binds destination, revision, comment and video", async t => {
	const {dir, meta, options, args, approve, calls} = await sharing(t);
	for (const change of [[dir, "--issue", "95"], [dir, "--pr", "150"], [...args, "--issue", "95"]]) {
		await assert.rejects(share([...change, ...approve], options));
	}
	await assert.rejects(share([...args, ...approve], {...options, repo: "other/plugin"}), /Approval/);
	for (const edit of [{revision: "b".repeat(40)}, {title: "Other"}, {result: "Different result"}]) {
		await writeFile(join(dir, "evidence.json"), JSON.stringify({...meta, ...edit}));
		await assert.rejects(share([...args, ...approve], options), /Approval/);
	}
	await writeFile(join(dir, "demo.webm"), Buffer.concat([video, video]));
	await assert.rejects(share([...args, ...approve], options), /video changed/);
	assert.equal(calls.length, 0);
});

test("a changed PR head or an issue that is actually a PR blocks the attachment", async t => {
	const {dir, options, args, approve} = await sharing(t);
	options.run = ([cmd]) => {
		assert.equal(cmd, "api");
		return JSON.stringify({head: {sha: "b".repeat(40)}, pull_request: {}});
	};
	await assert.rejects(share([...args, ...approve], options), /head changed/);
	const issue = [dir, "--issue", "95"];
	const preview = await share(issue, options);
	await assert.rejects(share([...issue, "--approve", preview.split(" ").at(-1)], options), /Use --pr/);
});

test("a transferred issue or renamed repository cannot redirect an approved upload", async t => {
	const {dir, options} = await sharing(t);
	for (const kind of ["issue", "pr"]) {
		const args = [dir, `--${kind}`, "95"];
		const preview = await share(args, options);
		const htmlUrl = kind === "issue"
			? "https://github.com/team/other/issues/33" : "https://github.com/team/new/pull/95";
		options.run = ([cmd]) => {
			assert.equal(cmd, "api", "Upload attempted after a redirect");
			return JSON.stringify({head: {sha: story.revision}, number: kind === "issue" ? 33 : 95, html_url: htmlUrl});
		};
		await assert.rejects(share([...args, "--approve", preview.split(" ").at(-1)], options), /destination changed/);
	}
});

for (const kind of ["pr", "issue"]) {
	test(`only the approved ${kind} attachment is staged and a retry cannot duplicate a post`, async t => {
		const {dir, repo, options} = await sharing(t);
		const args = [dir, `--${kind}`, "150"];
		const preview = await share(args, options);
		const submit = () => share([...args, "--approve", preview.split(" ").at(-1)], options);
		const url = `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/150#issuecomment-19`;
		let body;
		let posts = 0;
		options.run = async (command, cwd) => {
			if (command[0] === "api") {
				if (command.at(-1).endsWith("issues/comments/19")) {
					return JSON.stringify({body: `${body}\nhttps://github.com/user-attachments/assets/example`});
				}
				await writeFile(join(dir, "demo.webm"), "changed after approval");
				return JSON.stringify({head: {sha: story.revision}, number: 150, html_url: url.split("#")[0]});
			}
			assert.deepEqual(command, [kind, "comment", "150", "--repo", `github.com/${repo}`,
				"--body-file", "comment.md", "--attach", "demo.webm"]);
			posts += 1;
			assert.deepEqual(await readFile(join(cwd, "demo.webm")), video);
			body = await readFile(join(cwd, "comment.md"), "utf8");
			assert(preview.includes(body));
			if (kind === "issue") { throw new Error("Lost response"); }
			return url;
		};
		if (kind === "issue") {
			await assert.rejects(submit(), /Lost response/);
		} else {
			assert.equal(await submit(), url);
		}
		await writeFile(join(dir, "demo.webm"), video);
		await assert.rejects(submit(), /Existing or uncertain post/);
		assert.equal(posts, 1);
	});
}
