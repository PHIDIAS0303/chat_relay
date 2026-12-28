import {execFile} from "node:child_process";
import {randomUUID} from "node:crypto";
import {promisify} from "node:util";
import {resolve} from "node:path";

const version = "2.1.25";

async function runDocker(...args) {
	return (await promisify(execFile)("docker", args, {maxBuffer: 4194304})).stdout.trim();
}

export async function runGameTest(docker, {
	external, clientTest, client, signal, print = line => process.stdout.write(`${line}\n`),
}) {
	// Let Docker settle the current command before cleanup, even on Ctrl+C.
	function step(...args) {
		signal?.throwIfAborted();
		return docker(...args);
	}
	const volume = external || `chat-relay-headless-linux-amd64-${version}`;
	if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(volume)) { throw new Error("Expected a Docker volume name"); }

	// Reuse a prepared volume read-only. Only our own cache can be populated on a miss.
	if (!external) {
		await step("volume", "create", "--label", "chat-relay.cache=headless", volume);
	}
	const info = JSON.parse(await step("volume", "inspect", volume))[0];
	if (!external && info.Labels?.["chat-relay.cache"] !== "headless") {
		throw new Error("Refusing to populate an unrelated volume");
	}
	if (clientTest) {
		if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(client ?? "")) {
			throw new Error("Set CHAT_RELAY_CLIENT_VOLUME to a prepared full Factorio client volume");
		}
		await step("volume", "inspect", client);
	}
	// Parallel builds can share an image ID. Only this run owns the tag.
	const image = `chat-relay-game:${randomUUID()}`;
	let built = false;
	let failure;
	try {
		await step("build", "--quiet", "--tag", image, "-f", "ci/smoke.Dockerfile",
			...clientTest ? ["--build-arg", "WITH_CLIENT=true"] : [], ".");
		built = true;
		await runSuite(step, image, {volume, external, client: clientTest ? client : undefined, print});
		signal?.throwIfAborted();
	} catch (error) {
		failure = error;
		throw error;
	} finally {
		try {
			// Docker can finish tagging before its CLI reports a build failure.
			if (built || await docker("image", "ls", "--quiet", "--filter", `reference=${image}`)) {
				await docker("image", "rm", "--no-prune", image);
			}
		} catch (cleanup) {
			if (failure) { throw new AggregateError([failure, cleanup], `Game test and cleanup of ${image} failed`); }
			throw cleanup;
		}
	}
}

async function runSuite(docker, image, {volume, external, client, print}) {
	const mount = `type=volume,src=${volume},dst=/opt/factorio`;
	const bin = `/opt/factorio/${version}/bin/x64/factorio`;
	const run = ["run", "--rm", "--pull", "never", "--network", "none", "--user", "node", "--read-only",
		"--mount", `${mount},readonly`, "--tmpfs", "/tmp:rw,exec,mode=1777"];
	if (await docker(...run, image, "sh", "-c", 'test ! -x "$1" || echo ready', "check", bin) !== "ready") {
		if (external) { throw new Error(`External cache missing ${bin}`); }
		print(`Downloading headless Factorio ${version} once`);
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
	print(`Using ${volume} read-only`);
	if (client) {
		run.push("--mount", `type=volume,src=${client},dst=/client,readonly`, "--env", "HOME=/tmp",
			"--env", "LIBGL_ALWAYS_SOFTWARE=1");
		const full = await docker(...run, image, "/client/bin/x64/factorio", "--version");
		if (!full.startsWith(`Version: ${version} `) || !full.includes("linux64, full)")) {
			throw new Error(`Expected a full Linux Factorio ${version} client`);
		}
	}
	print(await docker(...run, "--init",
		"--mount", `type=bind,src=${resolve("ci/game")},dst=/suite,readonly`,
		"--env", `FACTORIO_VERSION=${version}`, image,
		...client ? ["xvfb-run", "-a", "-s", "-screen 0 1024x768x24", "node", "/suite/run.mjs", "--client"]
			: ["node", "/suite/run.mjs"]));
}

if (import.meta.main) {
	const stop = new AbortController();
	for (const name of ["SIGINT", "SIGTERM"]) {
		process.once(name, () => {
			process.exitCode = name === "SIGINT" ? 130 : 143;
			process.stderr.write(`${name} received. Waiting for Docker cleanup.\n`);
			stop.abort();
		});
	}
	try {
		await runGameTest(runDocker, {
			external: process.env.CHAT_RELAY_GAME_CACHE,
			clientTest: process.argv.includes("--client"),
			client: process.env.CHAT_RELAY_CLIENT_VOLUME,
			signal: stop.signal,
		});
	} catch (error) {
		if (error !== stop.signal.reason) { throw error; }
	}
}
