// Also piped to Node inside each service. Keep this probe self-contained and read-only.
/* eslint-disable node/no-sync */
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {lstatSync, readdirSync, readFileSync, realpathSync} from "node:fs";
import {join} from "node:path";

// Compare the shipped runtime, including server-only changes that keep the same version and web bundle.
// Dependencies and npm's local installation metadata are specific to each service.
export function buildHash(root) {
	const hash = createHash("sha256");
	function visit(name) {
		const file = join(root, name);
		const stat = lstatSync(file);
		if (stat.isDirectory()) {
			for (const entry of readdirSync(file).sort()) { visit(`${name}/${entry}`); }
			return;
		}
		assert(stat.isFile(), "Unexpected link or special file in Chat Relay package");
		hash.update(JSON.stringify([name, stat.size])).update(readFileSync(file));
	}
	for (const part of ["package.json", "dist", "module"]) { visit(part); }
	return hash.digest("hex");
}

export function registeredPath(list) {
	const entries = list.filter(([name]) => name === "chat_relay");
	assert.equal(entries.length, 1, "Expected a single Chat Relay registration");
	// Clusterio looks up relative registrations as package names.
	const path = entries[0][1];
	assert(["/clusterio/plugins/chat_relay", "/clusterio/external_plugins/chat_relay"].includes(path),
		"Unknown Chat Relay registration");
	return path;
}

if (import.meta.main) {
	const path = registeredPath(JSON.parse(readFileSync("/clusterio/plugin-list.json", "utf8")));
	assert.equal(realpathSync(path), path, "Unexpected Chat Relay link");
	process.stdout.write(JSON.stringify({path, digest: buildHash(path), node: process.versions.node}));
}
