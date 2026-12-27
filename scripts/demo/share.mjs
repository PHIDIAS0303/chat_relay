// This is the only entry point that can contact GitHub. The default is an offline preview.
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {homedir, tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {parseArgs, promisify} from "node:util";
import {readJson} from "./capture.mjs";
import {digest, evidence} from "./review.mjs";

const exec = promisify(execFile);
async function gh(args, cwd) {
	const {stdout} = await exec("gh", args, {cwd, encoding: "utf8", windowsHide: true,
		env: {...process.env, GH_PROMPT_DISABLED: "1", GH_HOST: "github.com"}});
	return stdout.trim();
}

async function post({repo, kind, number, revision, body, id, bytes}, run, receipts) {
	const api = async path => JSON.parse(await run(["api", "--hostname", "github.com", `repos/${repo}/${path}`]));
	const remote = await api(`${kind === "pr" ? "pulls" : "issues"}/${number}`);
	if (kind === "pr") {
		assert.equal(remote.head.sha, revision, "The PR head changed. Record and review again.");
	} else {
		assert(!remote.pull_request, "Use --pr for a pull request");
	}
	// GitHub can follow redirects on reads. Check the canonical destination before any upload.
	const expected = `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`;
	assert(remote.number === Number(number) && remote.html_url?.toLowerCase() === expected.toLowerCase(),
		"The GitHub destination changed. Check the repository and number before approving again.");
	const parent = await realpath(tmpdir());
	const work = await mkdtemp(join(parent, "demo-share-"));
	try {
		// Upload the bytes we actually checked. Never forward a path from a report.
		await writeFile(join(work, "demo.webm"), bytes, {flag: "wx"});
		await writeFile(join(work, "comment.md"), body, {flag: "wx"});
		await mkdir(receipts, {recursive: true});
		const receipt = join(receipts, id);
		await writeFile(receipt, "pending", {flag: "wx"}).catch(error => {
			if (error.code !== "EEXIST") { throw error; }
			throw new Error(`Existing or uncertain post. Check GitHub and ${receipt} before retrying.`);
		});
		const url = await run([kind, "comment", number, "--repo", `github.com/${repo}`,
			"--body-file", "comment.md", "--attach", "demo.webm"], work);
		const target = `${remote.html_url}#issuecomment-`;
		assert(url.startsWith(target) && /^\d+$/.test(url.slice(target.length)), "Verify the post on GitHub");
		const comment = await api(`issues/comments/${url.slice(target.length)}`);
		assert(comment.body.includes(body.trim()) && comment.body.includes("github.com/user-attachments/"),
			"Check the posted video on GitHub");
		await writeFile(receipt, url);
		return url;
	} finally {
		assert.equal(dirname(await realpath(work)), parent);
		await rm(work, {recursive: true, force: true, maxRetries: 3});
	}
}

export async function share(args, {repo, run = gh, receipts = join(homedir(), ".clusterio-demos", "receipts")} = {}) {
	const string = {type: "string"};
	const {positionals, values} = parseArgs({args, allowPositionals: true, options: {
		pr: string, issue: string, approve: string, help: {type: "boolean"},
	}});
	const usage = "pnpm run demo:share <review-directory> (--pr N | --issue N) [--approve ID]";
	if (values.help) { return usage; }
	assert(positionals.length === 1 && ("pr" in values) !== ("issue" in values), usage);
	assert.match(repo, /^[\w.-]+\/[\w.-]+$/);
	const [dir] = positionals;
	const kind = "pr" in values ? "pr" : "issue";
	const number = values[kind];
	assert.match(number, /^[1-9]\d*$/);
	const meta = await readJson(join(dir, "evidence.json"));
	const bytes = await readFile(join(dir, "demo.webm"));
	assert.deepEqual(evidence(meta, bytes), meta, "The video changed. Review the original or record again.");
	const {title, revision, result, sha256} = meta;
	const body = `**${title}** · ${revision.slice(0, 10)}\n\n${result}\n`;
	const id = digest(JSON.stringify({repo, kind, number, revision, body, sha256})).slice(0, 24);
	if (!("approve" in values)) {
		return `Offline preview for ${repo} ${kind} #${number}\n${body}\n` +
			`${join(dir, "demo.webm")}\nSHA-256 ${sha256}\n` +
			`Only after human review, repeat with --approve ${id}`;
	}
	assert.equal(values.approve, id, "Approval does not match the comment, video, revision and destination");
	return post({repo, kind, number, revision, body, id, bytes}, run, receipts);
}

if (import.meta.main) {
	const output = await share(process.argv.slice(2), {repo: "PHIDIAS0303/chat_relay"});
	process.stdout.write(`${output}\n`);
}
