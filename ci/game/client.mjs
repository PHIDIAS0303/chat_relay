import assert from "node:assert/strict";
import {execFile, spawn} from "node:child_process";
import {mkdir, writeFile} from "node:fs/promises";
import {promisify} from "node:util";

const home = "/tmp/client";
const player = "Ada";
const address = game => `127.0.0.1:${34190 + game.id}`;

async function startClient(game) {
	await mkdir(`${home}/mods`, {recursive: true});
	await writeFile(`${home}/config.ini`, [
		"; version=13", "[path]", "read-data=/client/data", `write-data=${home}`,
		"[general]", "locale=en", "[other]", "check-updates=false", "",
	].join("\n"));
	await writeFile(`${home}/player-data.json`, JSON.stringify({"service-username": player}));
	// The full client enables bundled mods (including Recycler) on first launch.
	const bundled = ["base", "quality", "elevated-rails", "space-age", "recycler"];
	await writeFile(`${home}/mods/mod-list.json`, JSON.stringify({
		mods: bundled.map(name => ({name, enabled: name === "base"})),
	}));
	return spawn("/client/bin/x64/factorio", [
		"--config", `${home}/config.ini`, "--mod-directory", `${home}/mods`,
		"--mp-connect", address(game), "--disable-audio", "--fullscreen=false",
		"--window-size", "1024x768", "--force-graphics-preset", "very-low",
	], {stdio: ["ignore", "pipe", "ignore"]});
}

/** Joins, switches, reconnects and quits with the full client. `stop` stops the controller. */
export async function checkTransfers({games, instance, events, until, observe, stop}) {
	const [first, second] = games;
	const rcon = (game, command) => instance("send-rcon", String(game.id), command);
	const expected = [
		"[Dev One] **`Ada`** joined the game · 1 online",
		"[Dev Two] **`Ada`** moved from Dev One to Dev Two · 1 online",
		"[Dev Two] **`Ada`** reconnected to Dev Two · 1 online",
		"[Dev Two] **`Ada`** left the game · 0 online",
	].map(content => ({channelId: first.channel, content}));
	// Exclude the initial server startup announcements. All later outbound posts count.
	const started = () => events.filter(e => e.content?.includes("STARTED"));
	await until("both startup announcements", () => started().length === 2);
	const start = events.length;
	const posts = () => events.slice(start).filter(e => e.channelId);
	const client = observe(await startClient(first));
	const joined = () => client.log.match(/ to\(InGame\)/g)?.length ?? 0;
	const confirm = async (count, online) => {
		await until(expected[count - 1].content, () => {
			if (online && (client.exitCode !== null || client.signalCode)) {
				throw new Error("Factorio client exited early");
			}
			if (/Connection refused/.test(client.log)) {
				throw new Error("Client connection refused, check the mod list");
			}
			return posts().length >= count;
		}, count === 1 ? 120 : 35);
		assert.deepEqual(posts(), expected.slice(0, count));
		// The announcement can arrive before the client has loaded the map.
		await until("the client to be in the game", () => joined() >= Math.min(count, 3));
		assert.equal(joined(), Math.min(count, 3));
		for (const game of games) {
			const roster = await rcon(game, "/players online");
			const expectedRoster = online === game ? ["Online players (1):", "Ada (online)"] : ["Online players (0):"];
			assert.deepEqual(roster.trim().split(/\s*\n\s*/), expectedRoster);
		}
		process.stdout.write(`Verified ${posts()[count - 1].content}\n`);
	};

	try {
		await confirm(1, first);
		// Ask the real player to switch, then accept Factorio's dialog on the private X display.
		// Connecting to the current address creates a fresh session on the same instance.
		for (const source of games) {
			const reply = await rcon(source, `/sc game.get_player("${player}").connect_to_server{` +
				`address="${address(second)}",name="${second.name}"} ` +
				`log("switch from ${source.name}") rcon.print("requested")`);
			assert.equal(reply.trim(), "requested");
			// The client runs the same command in the same tick, so its own log says when it has the dialog.
			await until("the dialog of the client", () => client.log.includes(`switch from ${source.name}`), 20);
			await promisify(execFile)("xdotool", ["key", "e"]);
			await confirm(source === first ? 2 : 3, second);
		}

		// SIGTERM lets Factorio send Quit.
		client.kill("SIGTERM");
		await confirm(4, null);
		await until("client shutdown", () => client.exitCode !== null || client.signalCode);
		assert.equal(client.exitCode, 0);
		assert.equal(client.log.match(/Reason: SwitchingServers\./g)?.length, 2);
		assert.match(client.log, /Reason: Quit\./);

		// A game sends its lines in order, so nothing else is on its way from it once this one arrives. The relay may
		// still hold a join or leave for up to 30 seconds. It posts those when the controller stops.
		for (const game of games) {
			await rcon(game, "last line");
			expected.push({channelId: game.channel, content: `[${game.name}] **\`<server>\`**: last line`});
			await until(`the last line of ${game.name}`, () => posts().length >= expected.length, 10);
		}
		await stop();
		assert.deepEqual(posts(), expected);
		process.stdout.write("Verified all four posts with no duplicates and nothing held back\n");
	} finally {
		if (client.exitCode === null && !client.signalCode) { client.kill("SIGKILL"); }
	}
}
