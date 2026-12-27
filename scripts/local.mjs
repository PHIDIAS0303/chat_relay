// CLI only. Serialize filesystem and process operations during the plugin swap.
/* eslint-disable node/no-sync */
// Operator command for the local Surface Export Compose stack. Never run in PR CI.
import assert from "node:assert/strict";
import {execFileSync, spawnSync} from "node:child_process";
import {
	existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, writeFileSync,
} from "node:fs";
import {basename, join, resolve} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {checkGames, directory, installation, plugin, replace, stopStack} from "./deployment.mjs";
import {buildHash} from "./installed.mjs";

const root = resolve(process.env.SURFACE_EXPORT_ROOT ?? "../../FactorioSurfaceExport");
const plugins = join(root, "docker/seed-data/external_plugins");
const live = join(plugins, "chat_relay");
const archive = join(root, "ci-artifacts", "chat-relay");
const url = "http://127.0.0.1:8080/";
export const controller = "surface-export-controller";
const names = [controller, "surface-export-host-1", "surface-export-host-2"];
const [action, id] = process.argv.slice(2);

function docker(...args) {
	return execFileSync("docker", args, {encoding: "utf8", timeout: 300000, maxBuffer: 4194304}).trim();
}

// Never forward private CLI inputs, credentials, request bodies or child process errors.
export function execute(service, args, input, label, allowPastJob = false) {
	try {
		const result = spawnSync("docker", ["exec", "-i", "--user", "clusterio", service, ...args], {
			input, encoding: "utf8", stdio: "pipe", timeout: 90000, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
		});
		const output = JSON.parse(result.stdout);
		// A status query about a previous failed/cancelled upload exits 1, even when idle.
		assert(!result.error && (result.status === 0 || (allowPastJob && result.status === 1
			&& ["failed", "cancelled"].includes(output.job?.state))));
		return output;
	} catch {
		throw new Error(`Could not confirm ${label} on ${service}. Check the service and permissions.`);
	}
}

export function control(args, input) {
	return execute(controller, [
		"/clusterio/node_modules/.bin/clusterioctl", "--config", "/clusterio/tokens/config-control.json",
		"--log-level", "error", "--output", "json", ...args.map(String),
	], input, args.slice(0, 3).join(" "), args.join(" ") === "chat-relay icons job");
}

function state(name) {
	return docker("inspect", "--format", "{{.State.Status}} {{.State.Health.Status}}", name);
}

async function http(path) {
	const result = await fetch(url + path, {signal: AbortSignal.timeout(5000), redirect: "error"});
	assert(result.ok, `HTTP failed for ${path}`);
	return result;
}

function inspectService(name, sharedOnly) {
	assert.equal(state(name), "running healthy", `${name} is not healthy`);
	const mounts = JSON.parse(docker("inspect", "--format", "{{json .Mounts}}", name));
	const probe = readFileSync(new URL("./installed.mjs", import.meta.url));
	const info = execute(name, ["node", "--input-type=module", "-"], probe, "the registered Chat Relay build");
	const kind = installation(info.path, mounts, plugins, name === controller, sharedOnly);
	if (name === controller) {
		const ports = JSON.parse(docker("inspect", "--format", "{{json .NetworkSettings.Ports}}", controller));
		assert(ports["8080/tcp"]?.some(port => port.HostPort === "8080"
			&& ["127.0.0.1", "0.0.0.0"].includes(port.HostIp)), "Controller is not serving localhost:8080");
	}
	process.stdout.write(`${name} · ${kind} · ${info.path} · Node ${info.node}\n`);
	return info;
}

// A disconnected game or host must not prevent recovery of a confirmed Discord test entry.
export function inspectController() {
	return inspectService(controller, false);
}

export function inspectInstallation(sharedOnly = false) {
	directory(root);
	directory(plugins);
	const build = plugin(live);
	const digest = buildHash(live);
	let path;
	for (const name of names) {
		const info = inspectService(name, sharedOnly);
		if (name === controller) { path = info.path; }
		assert(info.digest === digest, `${name} loads a different Chat Relay build from ${info.path}`);
	}
	return {...build, digest, path};
}

export async function verify({expected, empty = false, sharedOnly = false} = {}) {
	const {main, version, digest, path} = inspectInstallation(sharedOnly);
	const relay = (await (await http("api/plugins")).json()).find(p => p.name === "chat_relay");
	assert(relay?.enabled && relay.loaded && relay.version === version && relay.web.main === basename(main),
		"Controller plugin differs from the mounted build");
	await http("chat_relay");
	const assets = join(live, "dist/web/static");
	for (const file of readdirSync(assets).filter(f => /\.(js|css)$/.test(f))) {
		const data = await (await http(`static/${file}`)).arrayBuffer();
		assert(readFileSync(join(assets, file)).equals(Buffer.from(data)), `Stale dashboard asset ${file}`);
	}
	const games = checkGames(control(["host", "list"]), control(["instance", "list"]));
	if (expected) { assert.deepEqual(games, expected, "Instance assignments changed"); }
	for (const game of games) {
		const {result} = control(["instance", "send-rcon", game.id, "/players online"]);
		const count = result.match(/Online players \((\d+)\)/)?.[1];
		assert(count !== undefined, `Could not verify ${game.name}`);
		if (empty) { assert.equal(count, "0", `${game.name} has players online`); }
		process.stdout.write(`${game.name} running, online ${count}\n`);
	}
	process.stdout.write(`Verified ${version} ${main} (runtime ${digest.slice(0, 12)})\n`);
	return {games, path, digest};
}

const stop = options => stopStack(docker, names, options);

async function start() {
	for (const name of names) {
		if (!state(name).startsWith("running ")) { docker("start", name); }
		for (let n = 0; state(name) !== "running healthy"; n++) {
			if (n >= 90) { throw new Error(`${name} failed to become healthy`); }
			await wait(2000);
		}
	}
}

function stage(work) {
	const candidate = join(work, "stage/chat_relay");
	mkdirSync(candidate, {recursive: true});
	execFileSync("tar", ["-xzf", "dist/chat_relay.tgz", "--strip-components=1", "-C", candidate]);
	plugin(candidate);
	const image = docker("inspect", "--format", "{{.Image}}", names[1]);
	const output = docker("run", "--rm", "--entrypoint", "bash", "--mount",
		`type=bind,src=${join(work, "stage")},dst=/clusterio/external_plugins`,
		image, "-ec", "source /scripts/install-plugins.sh; install_external_plugins /clusterio/external_plugins");
	assert(!output.includes("WARNING: npm install failed"), "Plugin dependency installation failed");
	assert(!existsSync(join(candidate, "node_modules/@clusterio")), "Duplicate Clusterio dependencies");
	return candidate;
}

async function change() {
	inspectInstallation(true);
	mkdirSync(archive, {recursive: true});
	directory(archive);
	const lock = join(archive, "lock");
	mkdirSync(lock);
	try {
		const work = mkdtempSync(join(archive, "run-"));
		const backup = join(work, "previous");
		process.stdout.write(`Operation ${basename(work)} in ${archive}\n`);
		let candidate;
		if (action === "rollback") {
			assert.match(id ?? "", /^run-[a-zA-Z0-9]{6}$/, "Pass the previous operation ID");
			candidate = join(directory(join(archive, id)), "previous");
		} else {
			candidate = stage(work);
		}
		const {games} = await verify({empty: true, sharedOnly: true});
		const revision = execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim();
		const plan = {games, live, candidate, backup, revision, action, build: plugin(candidate)};
		writeFileSync(join(work, "plan.json"), JSON.stringify(plan, null, 2));
		if (action === "stage") { return; }
		await replace({live, candidate, backup, stop, start, verify: async () => {
			for (let n = 0; ; n++) {
				try { return await verify({expected: games, sharedOnly: true}); } catch (err) {
					if (n >= 5) { throw err; }
					await wait(5000);
				}
			}
		}});
		process.stdout.write(`To undo, run pnpm run deploy:rollback ${basename(work)}\n`);
	} finally {
		rmdirSync(lock);
	}
}

if (import.meta.main) {
	if (["doctor", "verify", "preflight"].includes(action)) {
		await verify({empty: action !== "verify", sharedOnly: action === "preflight"});
	} else if (["deploy", "stage", "rollback"].includes(action)) {
		await change();
	} else {
		throw new Error("Expected doctor, preflight, stage, verify, deploy or rollback");
	}
}
