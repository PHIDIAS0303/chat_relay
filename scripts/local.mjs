// CLI only. Serialize filesystem and process operations during the plugin swap.
/* eslint-disable node/no-sync */
// Operator command for the local Surface Export Compose stack. Never run in PR CI.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {
	existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, writeFileSync,
} from "node:fs";
import {basename, join, resolve} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {bindPath, checkGames, directory, plugin, replace} from "./deployment.mjs";

const root = directory(resolve(process.env.SURFACE_EXPORT_ROOT ?? "../../FactorioSurfaceExport"));
const plugins = directory(join(root, "docker/seed-data/external_plugins"));
const live = join(plugins, "chat_relay");
const archive = join(root, "ci-artifacts", "chat-relay");
const url = "http://127.0.0.1:8080/";
const controller = "surface-export-controller";
const names = [controller, "surface-export-host-1", "surface-export-host-2"];
const [action, id] = process.argv.slice(2);

function docker(...args) {
	return execFileSync("docker", args, {encoding: "utf8", timeout: 300000, maxBuffer: 4194304}).trim();
}

function ctl(...args) {
	return JSON.parse(docker("exec", "--user", "clusterio", controller, "/clusterio/node_modules/.bin/clusterioctl",
		"--config", "/clusterio/tokens/config-control.json", "--log-level", "error", "--output", "json", ...args));
}

function state(name) {
	return docker("inspect", "--format", "{{.State.Status}} {{.State.Health.Status}}", name);
}

async function http(path) {
	const result = await fetch(url + path, {signal: AbortSignal.timeout(5000), redirect: "error"});
	assert(result.ok, `HTTP failed for ${path}`);
	return result;
}

async function verify(expected) {
	for (const name of names) {
		assert.equal(state(name), "running healthy", `${name} is not healthy`);
		const mounts = JSON.parse(docker("inspect", "--format", "{{json .Mounts}}", name));
		const shared = mounts.find(m => m.Destination === "/clusterio/external_plugins");
		assert(shared?.Type === "bind" && bindPath(shared.Source) === bindPath(plugins), `Wrong mount on ${name}`);
		assert(!mounts.some(m => m.Destination.startsWith("/clusterio/external_plugins/")), "Nested plugin mount");
	}
	const {main, version} = plugin(live);
	const relay = (await (await http("api/plugins")).json()).find(p => p.name === "chat_relay");
	assert(relay?.enabled && relay.loaded && relay.version === version && relay.web.main === basename(main),
		"Controller plugin differs from the mounted build");
	await http("chat_relay");
	const assets = join(live, "dist/web/static");
	for (const file of readdirSync(assets).filter(f => /\.(js|css)$/.test(f))) {
		const data = await (await http(`static/${file}`)).arrayBuffer();
		assert(readFileSync(join(assets, file)).equals(Buffer.from(data)), `Stale dashboard asset ${file}`);
	}
	const games = checkGames(ctl("host", "list"), ctl("instance", "list"));
	if (expected) { assert.deepEqual(games, expected, "Instance assignments changed"); }
	for (const game of games) {
		const {result} = ctl("instance", "send-rcon", String(game.id), "/players online");
		const count = result.match(/Online players \((\d+)\)/)?.[1];
		assert(count !== undefined, `Could not verify ${game.name}`);
		if (!expected && action !== "verify") { assert.equal(count, "0", `${game.name} has players online`); }
		process.stdout.write(`${game.name} running, online ${count}\n`);
	}
	process.stdout.write(`Verified ${version} ${main}\n`);
	return games;
}

function stop() {
	const running = names.filter(name => state(name).startsWith("running "));
	const hosts = running.filter(name => name !== controller);
	if (hosts.length) { docker("stop", "--time", "120", ...hosts); }
	if (running.includes(controller)) { docker("stop", "--time", "90", controller); }
	for (const name of running) {
		assert.equal(docker("inspect", "--format", "{{.State.ExitCode}}", name), "0", `Unclean stop ${name}`);
	}
}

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
		const games = await verify();
		const revision = execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim();
		const plan = {games, live, candidate, backup, revision, action, build: plugin(candidate)};
		writeFileSync(join(work, "plan.json"), JSON.stringify(plan, null, 2));
		if (action === "stage") { return; }
		await replace({live, candidate, backup, stop, start, verify: async () => {
			for (let n = 0; ; n++) {
				try { return await verify(games); } catch (err) {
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

if (action === "doctor" || action === "verify") {
	await verify();
} else if (["deploy", "stage", "rollback"].includes(action)) {
	await change();
} else {
	throw new Error("Expected doctor, stage, verify, deploy or rollback");
}
