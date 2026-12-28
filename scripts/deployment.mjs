// CLI only. Serialize filesystem and process operations during the plugin swap.
/* eslint-disable node/no-sync */
import assert from "node:assert/strict";
import {lstatSync, readFileSync, realpathSync, renameSync} from "node:fs";
import {join, resolve} from "node:path";

export function directory(path) {
	assert(lstatSync(path).isDirectory() && realpathSync(path) === resolve(path),
		`Unexpected directory or link ${path}`);
	return path;
}

export function plugin(path) {
	directory(path);
	const read = file => JSON.parse(readFileSync(join(path, file), "utf8"));
	const {name, version} = read("package.json");
	assert.equal(name, "@phidias0303/chat_relay", "Unexpected plugin");
	const {main} = read("dist/web/manifest.json");
	assert.match(main, /^static\/chat_relay-[\w-]+\.js$/);
	for (const file of [`dist/web/${main}`, "dist/node/instance.js", "dist/node/controller.js", "module/events.lua"]) {
		assert(lstatSync(join(path, file)).isFile(), `Missing ${file}`);
	}
	return {main, version};
}

export function bindPath(source) {
	return resolve(source.replace(/^\/(?:run\/desktop\/mnt\/host|host_mnt)\/([a-z])\//i, "$1:/")).toLowerCase();
}

// Only the controller may load a baked-in copy. A missing bind alone proves nothing.
export function installation(path, mounts, plugins, controller, sharedOnly = false) {
	const shared = "/clusterio/external_plugins";
	const image = "/clusterio/plugins/chat_relay";
	const binds = mounts.filter(m => m.Destination === shared);
	assert(!mounts.some(m => m.Destination.startsWith(`${shared}/`)), "Nested plugin mount");
	assert(!mounts.some(m => m.Destination === "/" || m.Destination === "/clusterio"
		|| m.Destination === "/clusterio/plugin-list.json"), "Unexpected Clusterio mount");
	if (controller && path === image) {
		assert(!binds.length && !mounts.some(m => m.Destination === image || image.startsWith(`${m.Destination}/`)
			|| m.Destination.startsWith(`${image}/`)), "Ambiguous controller installation");
		assert(!sharedOnly, "The controller uses an image. This operation would update only the hosts." +
			" Install a matching controller image and host package together.");
		return "image";
	}
	assert.equal(path, `${shared}/chat_relay`, "Unexpected registered Chat Relay path");
	assert(binds.length === 1 && binds[0].Type === "bind" && bindPath(binds[0].Source) === bindPath(plugins),
		"Wrong shared plugin mount");
	return "shared";
}

export function checkGames(hosts, instances) {
	const connected = hosts.filter(h => h.connected);
	assert.equal(connected.length, 2, "Expected two connected hosts");
	const games = instances.filter(i => !i.isTemplate);
	assert.equal(games.length, 2, "Expected exactly two games");
	for (const host of connected) {
		assert(games.some(i => i.assignedHost === host.id && i.status === "running"),
			"Expected a running game per host");
	}
	return games.sort((a, b) => a.id - b.id).map(({id, name, assignedHost}) => ({id, name, assignedHost}));
}

// A bad replacement can exit nonzero. Restore the previous files only after
// Docker confirms every process has stopped, even during recovery.
export function stopStack(docker, [controller, ...hosts], {recovering = false} = {}) {
	const inspect = name => docker("inspect", "--format", "{{.State.Status}} {{.State.ExitCode}}", name);
	const running = name => inspect(name).startsWith("running ");
	const active = hosts.filter(running);
	if (active.length) { docker("stop", "--time", "120", ...active); }
	if (running(controller)) { docker("stop", "--time", "90", controller); }
	for (const name of [controller, ...hosts]) {
		const [status, code] = inspect(name).split(" ");
		assert.equal(status, "exited", `Cannot swap files while ${name} is ${status}`);
		if (!recovering) { assert.equal(code, "0", `Unclean stop ${name}`); }
	}
}

// Keep the rollback copy until the replacement has booted and passed all probes.
export async function replace({live, candidate, backup, stop, start, verify}) {
	plugin(live);
	plugin(candidate);
	let saved = false;
	let installed = false;
	try {
		await stop();
		renameSync(live, backup);
		saved = true;
		renameSync(candidate, live);
		installed = true;
		await start();
		await verify();
	} catch (error) {
		try {
			if (installed) {
				await stop({recovering: true});
				renameSync(live, candidate);
			}
			if (saved) { renameSync(backup, live); }
			await start();
			await verify();
		} catch (recovery) {
			throw new AggregateError([error, recovery], `Recovery failed. Inspect ${live} and ${backup}`);
		}
		throw new Error("Deployment failed. Previous installation verified.", {cause: error});
	}
}
