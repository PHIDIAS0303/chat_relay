import {execFile} from "node:child_process";
import {appendFile, readFile, writeFile} from "node:fs/promises";
import {promisify} from "node:util";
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

export function nextBetaVersion(baseVersion, publishedVersions = [], existingTags = []) {
	const base = parseStableVersion(baseVersion);
	const prefix = `${base}-beta.`;
	let max = 0;
	for (const entry of [...publishedVersions, ...existingTags.map(t => t.replace(/^v/, ""))]) {
		if (!entry.startsWith(prefix)) { continue; }
		const rest = entry.slice(prefix.length);
		if (/^[1-9]\d*$/.test(rest)) {
			max = Math.max(max, Number(rest));
		}
	}
	return `${base}-beta.${max + 1}`;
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
	parseReleaseTag(version);
	const updated = text.replace(/("version"\s*:\s*")([^"]+)(")/, `$1${version}$3`);
	if (updated === text && JSON.parse(text).version !== version) {
		throw new Error("Could not update version field in package.json");
	}
	return updated;
}

async function fetchNpmVersions() {
	const res = await fetch(`https://registry.npmjs.org/${packageName.replace("/", "%2F")}`);
	if (res.status === 404) { return []; }
	if (!res.ok) { throw new Error(`npm registry returned HTTP ${res.status}`); }
	const data = await res.json();
	return Object.keys(data.versions ?? {});
}

async function listGitTags() {
	const {stdout} = await exec("git", ["tag", "--list"]);
	return stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

if (import.meta.main) {
	const [mode, rawBase] = process.argv.slice(2);
	const base = parseStableVersion(rawBase);
	const changelog = await readFile("CHANGELOG.md", "utf8");
	const npmVersions = await fetchNpmVersions();
	if (npmVersions.includes(base)) {
		throw new Error(`${packageName}@${base} is already published on npm`);
	}

	let version;
	let channel;
	if (mode === "beta") {
		const tags = await listGitTags();
		version = nextBetaVersion(base, npmVersions, tags);
		channel = "beta";
	} else if (mode === "production") {
		version = base;
		channel = "latest";
	} else {
		throw new Error("Usage: node ci/promote.mjs <beta|production> <X.Y.Z>");
	}

	const notes = extractReleaseNotes(changelog, version);
	const pkgText = await readFile("package.json", "utf8");
	await writeFile("package.json", stampPackageJson(pkgText, version));
	await writeFile("dist/release-notes.md", `${notes}\n`);

	const tag = `v${version}`;
	if (process.env.GITHUB_OUTPUT) {
		await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\ntag=${tag}\nchannel=${channel}\n`);
	}
	process.stdout.write(`Prepared ${packageName}@${version} (${channel}, tag ${tag})\n`);
}
