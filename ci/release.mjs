import {appendFile, readFile, writeFile} from "node:fs/promises";

// Keep dist-tags explicit. In particular, never default an unknown prerelease to latest.
export function releaseInfo(pkg, tag, changelog) {
	if (pkg.name !== "@phidias0303/chat_relay" || pkg.private) {
		throw new Error("Expected the public upstream Chat Relay package");
	}
	const version = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(alpha|beta|rc)\.(?:0|[1-9]\d*))?$/;
	const match = version.exec(pkg.version);
	if (!match || (tag !== pkg.version && tag !== `v${pkg.version}`)) {
		throw new Error(`Invalid version or mismatched release tag ${tag} for ${pkg.version}`);
	}

	const sections = changelog.replaceAll("\r\n", "\n").split(/^## /m).slice(1);
	const heading = `v${pkg.version}\n`;
	const entries = sections.filter(section => section.startsWith(heading));
	const notes = entries[0]?.slice(heading.length).trim();
	if (entries.length !== 1 || !notes) {
		throw new Error(`Expected one nonempty CHANGELOG.md section for v${pkg.version}`);
	}
	return {channel: match[1] ?? "latest", notes};
}

if (import.meta.main) {
	const pkg = JSON.parse(await readFile("package.json", "utf8"));
	const tag = process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : `v${pkg.version}`;
	const {channel, notes} = releaseInfo(pkg, tag, await readFile("CHANGELOG.md", "utf8"));
	await writeFile("dist/release-notes.md", `${notes}\n`);
	if (process.env.GITHUB_OUTPUT) {
		await appendFile(process.env.GITHUB_OUTPUT, `channel=${channel}\n`);
	}
	process.stdout.write(`${pkg.name}@${pkg.version} → ${channel}\n`);
}
