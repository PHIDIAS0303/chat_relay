import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {resolve} from "node:path";

const version = "2.1.25";
const external = process.env.CHAT_RELAY_GAME_CACHE;
const volume = external || `chat-relay-headless-linux-amd64-${version}`;
if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(volume)) { throw new Error("Expected a Docker volume name"); }

async function docker(...args) {
	return (await promisify(execFile)("docker", args, {maxBuffer: 4194304})).stdout.trim();
}

// Reuse a prepared volume read-only. Only our own cache can be populated on a miss.
const mount = `type=volume,src=${volume},dst=/opt/factorio`;
if (!external) {
	await docker("volume", "create", "--label", "chat-relay.cache=headless", volume);
}
const info = JSON.parse(await docker("volume", "inspect", volume))[0];
if (!external && info.Labels?.["chat-relay.cache"] !== "headless") {
	throw new Error("Refusing to populate an unrelated volume");
}
const bin = `/opt/factorio/${version}/bin/x64/factorio`;
const image = await docker("build", "--quiet", "-f", "ci/smoke.Dockerfile", ".");
const run = ["run", "--rm", "--network", "none", "--user", "node", "--read-only",
	"--mount", `${mount},readonly`, "--tmpfs", "/tmp:rw,exec,mode=1777"];
if (await docker(...run, image, "sh", "-c", 'test ! -x "$1" || echo ready', "check", bin) !== "ready") {
	if (external) { throw new Error(`External cache missing ${bin}`); }
	process.stdout.write(`Downloading headless Factorio ${version} once\n`);
	await docker("run", "--rm", "--mount", mount, "--entrypoint", "bash",
		"ghcr.io/clusterio/clusterio-docker-host:2.1.2.r3", "-euc", `
		cd /opt/factorio
		work=$(mktemp -d)
		chmod 755 "$work"
		curl -fsSL --proto '=https' --retry 2 --max-time 300 -o /tmp/game.tar.xz \
			"https://www.factorio.com/get-download/$1/headless/linux64"
		tar -xf /tmp/game.tar.xz --strip-components=1 --no-same-owner -C "$work"
		"$work/bin/x64/factorio" --version | grep -F "Version: $1 "
		mv -T "$work" "$1"
	`, "install", version);
}
process.stdout.write(`Using ${volume} read-only\n`);
process.stdout.write(await docker(...run, "--init",
	"--mount", `type=bind,src=${resolve("ci/game")},dst=/suite,readonly`,
	"--env", `FACTORIO_VERSION=${version}`, image, "node", "/suite/run.mjs"));
process.stdout.write("\n");
