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
	compose("run", "--rm", "smoke", "node", "startup.test.mjs", "installed");
	compose("run", "--rm", "smoke", "node", "/text-only/startup.test.mjs", "absent");
	for (const phase of ["create", "restore"]) {
		compose("run", "--rm", "smoke", "node", "registry.mjs", phase);
	}
} finally {
	compose("down", "--volumes", "--rmi", "local");
}
