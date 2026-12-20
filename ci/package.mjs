/* eslint-disable node/no-sync */
import {execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";

// Keep parallel runs and their disposable volumes independent of any developer stack.
const project = `relay-smoke-${randomUUID()}`;
function compose(...args) {
	execFileSync("docker", ["compose", "-p", project, "-f", "ci/compose.yaml", ...args], {stdio: "inherit"});
}

try {
	compose("run", "--rm", "--build", "smoke");
	for (const phase of ["create", "restore"]) {
		compose("run", "--rm", "smoke", "node", "registry.mjs", phase);
	}
} finally {
	compose("down", "--volumes", "--rmi", "local");
}
