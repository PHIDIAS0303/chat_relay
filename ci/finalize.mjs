import {execFile} from "node:child_process";
import {createHash} from "node:crypto";
import {appendFile, readFile} from "node:fs/promises";
import {promisify} from "node:util";
import {packageName, parseReleaseTag} from "./release.mjs";

export function checkSource(artifact, run, jobs, tagCommit) {
	if (!/^release-[1-9]\d*$/.test(artifact.name) || artifact.expired || artifact.workflow_run.id !== run.id) {
		throw new Error("Expected an unexpired release artifact from this run");
	}
	if (run.path !== ".github/workflows/ci.yml" || run.event !== "push" || run.conclusion !== "success"
		|| !jobs.some(job => job.name === "stage" && job.conclusion === "success")) {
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
	if (metadata["dist-tags"]?.[channel] !== version) {
		throw new Error(`npm channel ${channel} does not point to ${version}`);
	}
	const integrity = `sha512-${createHash("sha512").update(tarball).digest("base64")}`;
	if (published.dist?.integrity !== integrity) {
		throw new Error("Published npm package differs from the tested artifact");
	}
}

async function selectArtifact(id) {
	if (!/^[1-9]\d*$/.test(id)) {
		throw new Error("Expected a numeric artifact ID");
	}
	const exec = promisify(execFile);
	const api = async path => {
		const {stdout} = await exec("gh", ["api", `repos/${process.env.GITHUB_REPOSITORY}/actions/${path}`]);
		return JSON.parse(stdout);
	};
	const artifact = await api(`artifacts/${id}`);
	const run = await api(`runs/${artifact.workflow_run.id}`);
	const tag = run.head_branch;
	const {channel} = parseReleaseTag(tag);
	const {stdout} = await exec("git", ["rev-parse", "--verify", `refs/tags/${tag}^{commit}`]);
	const {jobs} = await api(`runs/${run.id}/jobs`);
	checkSource(artifact, run, jobs, stdout.trim());
	await appendFile(process.env.GITHUB_OUTPUT, `run_id=${run.id}\ntag=${tag}\nchannel=${channel}\n`);
}

if (import.meta.main) {
	if (process.argv[2] === "--verify-npm") {
		const response = await fetch(`https://registry.npmjs.org/${packageName.replace("/", "%2F")}`);
		if (!response.ok) {
			throw new Error(`npm registry returned HTTP ${response.status}`);
		}
		checkPublished(await response.json(), process.env.TAG, await readFile("release/chat_relay.tgz"));
	} else {
		await selectArtifact(process.env.ARTIFACT_ID);
	}
}
