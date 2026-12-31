import {execFile} from "node:child_process";
import {createHash} from "node:crypto";
import {appendFile, readFile} from "node:fs/promises";
import {promisify} from "node:util";
import {packageName, parseReleaseTag, tryReleaseTag} from "./release.mjs";

const exec = promisify(execFile);
const releaseArtifact = /^release-[1-9]\d*$/;

async function api(path) {
	const {stdout} = await exec("gh", ["api", `repos/${process.env.GITHUB_REPOSITORY}/${path}`], {
		maxBuffer: 8 * 1024 * 1024,
	});
	return JSON.parse(stdout);
}

async function registry() {
	const response = await fetch(`https://registry.npmjs.org/${packageName.replace("/", "%2F")}`);
	if (!response.ok) {
		throw new Error(`npm registry returned HTTP ${response.status}`);
	}
	return response.json();
}

async function listPages(path, field) {
	const items = [];
	for (let page = 1; ; page++) {
		const result = await api(`${path}?per_page=100&page=${page}`);
		const batch = field ? result[field] : result;
		items.push(...batch);
		if (batch.length < 100) {
			return items;
		}
	}
}

function staged(run, jobs) {
	const publishJobs = new Set(["publish", "publish-beta", "publish-production", "stage"]);
	return run.path === ".github/workflows/ci.yml" && (run.event === "push" || run.event === "workflow_dispatch")
		&& run.conclusion === "success"
		&& jobs.some(job => publishJobs.has(job.name) && job.conclusion === "success");
}

// Each package rerun uploads a new immutable artifact. A retry of just the stage
// job reuses the last package job's artifact, even when the run attempt advances.
function candidates(artifacts, releases, metadata) {
	const existing = new Set(releases.map(release => tryReleaseTag(release.tag_name)?.version));
	const newest = new Map();
	for (const artifact of artifacts) {
		const source = artifact.workflow_run;
		if (artifact.expired || !releaseArtifact.test(artifact.name) || !source
			|| !source.repository_id || source.head_repository_id !== source.repository_id) {
			continue;
		}
		const info = tryReleaseTag(source.head_branch ?? "");
		if (!info || existing.has(info.version) || metadata.versions?.[info.version]?.name !== packageName) {
			continue;
		}
		const previous = newest.get(source.id);
		if (!previous || previous.id < artifact.id) {
			newest.set(source.id, artifact);
		}
	}
	return [...newest.values()];
}

async function sourceFor(artifact) {
	const run = await api(`actions/runs/${artifact.workflow_run.id}`);
	const {jobs} = await api(`actions/runs/${run.id}/jobs`);
	return {run, jobs};
}

// A successful stage job proves submission, never the current state of an npm approval.
export async function status(tag, {list = listPages, metadata = registry, source = sourceFor} = {}) {
	const {version, channel} = parseReleaseTag(tag);
	const [npm, releases, artifacts] = await Promise.all([
		metadata(), list("releases"), list("actions/artifacts", "artifacts"),
	]);
	const published = npm.versions[version]?.name === packageName;
	const release = releases.find(r => tryReleaseTag(r.tag_name)?.version === version);
	let submission = "No staging evidence in available CI artifacts";
	for (const artifact of artifacts) {
		const ref = artifact.workflow_run;
		if (!releaseArtifact.test(artifact.name) || !ref?.repository_id || ref.head_repository_id !== ref.repository_id
			|| tryReleaseTag(ref.head_branch ?? "")?.version !== version) { continue; }
		const {run, jobs} = await source(artifact);
		if (staged(run, jobs) && run.head_branch === ref.head_branch) {
			submission = `Stage job passed. Artifact ${artifact.id}${artifact.expired ? " (expired)" : ""}`;
			break;
		}
	}
	return [
		`${packageName}@${version}`,
		submission,
		published ? "Public on npm" : "Not public. Check Staged Packages on npm before retrying.",
		`npm ${channel} points to ${npm["dist-tags"][channel] ?? "no version"}`,
		release ? `GitHub ${release.draft ? "draft" : "release"} ${release.html_url}` : "No GitHub release found",
	];
}

export async function discover(id, {list = listPages, metadata = registry, source = sourceFor, get = api} = {}) {
	if (id && !/^[1-9]\d*$/.test(id)) {
		throw new Error("Expected a numeric artifact ID");
	}
	const artifacts = id ? [await get(`actions/artifacts/${id}`)] : await list("actions/artifacts", "artifacts");
	const releases = await list("releases");
	const queue = candidates(artifacts, releases, await metadata());
	const pending = new Map();
	for (const artifact of queue) {
		const {run, jobs} = await source(artifact);
		if (staged(run, jobs) && run.head_branch === artifact.workflow_run.head_branch) {
			const version = parseReleaseTag(run.head_branch).version;
			if (artifact.id > (pending.get(version) ?? 0)) {
				pending.set(version, artifact.id);
			}
		}
	}
	return [...pending.values()].map(String);
}

export function checkSource(artifact, run, jobs, tagCommit) {
	if (!releaseArtifact.test(artifact.name) || artifact.expired || artifact.workflow_run.id !== run.id) {
		throw new Error("Expected an unexpired release artifact from this run");
	}
	if (!staged(run, jobs)) {
		throw new Error("Expected a successful tag CI run with a completed npm stage job");
	}
	if (run.head_sha !== tagCommit || artifact.workflow_run.head_sha !== tagCommit) {
		throw new Error("Release tag no longer matches the staged commit");
	}
}

export function checkPublished(metadata, tag, tarball) {
	const {version, channel} = parseReleaseTag(tag);
	const published = metadata.versions?.[version];
	if (published?.name !== packageName || published.version !== version) {
		throw new Error(`${packageName}@${version} is not public yet. Check npm approval.`);
	}
	// Maintainers can approve several versions between scheduled checks.
	const current = metadata["dist-tags"]?.[channel];
	if (current !== version) {
		const next = tryReleaseTag(current ?? "");
		const moved = Date.parse(metadata.time?.[current]) > Date.parse(metadata.time?.[version]);
		if (!moved || next?.channel !== channel || metadata.versions[current]?.name !== packageName) {
			throw new Error(`npm channel ${channel} does not point to ${version}`);
		}
	}
	const integrity = `sha512-${createHash("sha512").update(tarball).digest("base64")}`;
	if (published.dist?.integrity !== integrity) {
		throw new Error("Published npm package differs from the tested artifact");
	}
	return {superseded: current !== version};
}

async function selectArtifact(id) {
	if (!/^[1-9]\d*$/.test(id)) {
		throw new Error("Expected a numeric artifact ID");
	}
	const artifact = await api(`actions/artifacts/${id}`);
	const {run, jobs} = await sourceFor(artifact);
	const tag = run.head_branch;
	const {channel} = parseReleaseTag(tag);
	const {stdout} = await exec("git", ["rev-parse", "--verify", `refs/tags/${tag}^{commit}`]);
	checkSource(artifact, run, jobs, stdout.trim());
	await appendFile(process.env.GITHUB_OUTPUT, `run_id=${run.id}\ntag=${tag}\nchannel=${channel}\n`);
}

if (import.meta.main) {
	if (process.argv[2] === "--status") {
		if (!process.argv[3]) { throw new Error("Supply the version or release tag"); }
		process.env.GITHUB_REPOSITORY = "PHIDIAS0303/chat_relay";
		process.stdout.write(`${(await status(process.argv[3])).join("\n")}\n`);
	} else if (process.argv[2] === "--discover") {
		const ids = await discover(process.env.ARTIFACT_ID);
		process.stdout.write(`Ready for GitHub release: ${ids.length}\n`);
		await appendFile(process.env.GITHUB_OUTPUT, `artifacts=${JSON.stringify(ids)}\n`);
	} else if (process.argv[2] === "--verify-npm") {
		const bytes = await readFile("release/chat_relay.tgz");
		const {superseded} = checkPublished(await registry(), process.env.TAG, bytes);
		await appendFile(process.env.GITHUB_OUTPUT, `superseded=${superseded}\n`);
	} else {
		await selectArtifact(process.env.ARTIFACT_ID);
	}
}
