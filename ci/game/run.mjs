import assert from "node:assert/strict";
import {execFile, fork} from "node:child_process";
import {mkdir, readFile, writeFile} from "node:fs/promises";
import {setTimeout as wait} from "node:timers/promises";
import {promisify} from "node:util";

const url = "http://127.0.0.1:8080/";
const directory = "/tmp/relay";
const version = process.env.FACTORIO_VERSION ?? "2.1.25";
const bin = app => `/consumer/node_modules/@clusterio/${app}/dist/node/${app}.js`;
const children = [];
const events = [];
const clientTest = process.argv.includes("--client");
const games = clientTest ? [
	{id: 1, name: "Dev One", channel: "111111111111111111"},
	{id: 2, name: "Dev Two", channel: "111111111111111111"},
] : [
	{id: 1, name: "Alpha", channel: "111111111111111111"},
	{id: 2, name: "Bravo", channel: "222222222222222222"},
];

async function command(app, ...args) {
	const {stdout} = await promisify(execFile)(process.execPath, [bin(app), "--log-level", "error", ...args], {
		cwd: directory, timeout: 60000,
	});
	return stdout;
}
const ctl = (...args) => command("ctl", ...args);
const instance = (...args) => ctl("instance", ...args);

async function until(label, check, seconds = 45) {
	const deadline = Date.now() + seconds * 1000;
	while (Date.now() < deadline) {
		const stopped = children.find(child => child.exitCode !== null || child.signalCode);
		if (stopped) { throw new Error(`Process exited during ${label}`); }
		if (await check()) { return; }
		await wait(250);
	}
	throw new Error(`Timed out waiting for ${label}`);
}

function launch(app, cwd, execArgv = []) {
	const child = fork(bin(app), ["run"], {cwd, execArgv, silent: true});
	children.push(child);
	child.log = "";
	for (const stream of [child.stdout, child.stderr]) {
		stream.on("data", chunk => { child.log = (child.log + chunk).slice(-32000); });
	}
	return child;
}

async function setup(cwd) {
	await mkdir(cwd);
	await writeFile(`${cwd}/plugin-list.json`, JSON.stringify([
		["chat_relay", "/consumer/node_modules/@phidias0303/chat_relay"],
		["session_stats", "/suite/provider"],
	]));
}

// Wait for each delivery separately. The log must confirm the route without including the text.
const expectedDeliveries = new Map(games.map(game => [game, 0]));
async function deliveries(game) {
	const log = await ctl("log", "query", "--instance", String(game.id), "--output", "json");
	assert.ok(!/route-Alpha|route-Bravo|attack-\d|Ada: reconnected/.test(log), "Discord text in instance log");
	return JSON.parse(log).filter(entry => entry.message === "[Chat Relay] Sent a Discord message to Factorio.").length;
}

async function sendChat(controller, game, authorName, content) {
	const expected = expectedDeliveries.get(game) + 1;
	expectedDeliveries.set(game, expected);
	controller.send({channelId: game.channel, authorName, content});
	await until(`delivery ${expected} to ${game.name}`, async () => await deliveries(game) === expected, 20);
}

/** Alpha has our commands and Bravo does not. Neither may run what somebody writes in Discord. */
async function checkInjection(game, controller) {
	const attacks = ['") injected = true --', '\\") injected = true --', '"..(function() injected = true end)().."'];
	const injected = async () => (
		await instance("send-rcon", String(game.id), "/sc rcon.print(tostring(rawget(_G, 'injected')))")
	).trim();
	for (const [index, attack] of attacks.entries()) {
		await sendChat(controller, game, "Eve", `attack-${index} ${attack}`);
	}
	assert.equal(await injected(), "nil", `${game.name} ran a Discord message`);
	if (game.id !== 1) {
		// The unpatched save sends no reply for a successful /sc command, but does report Lua errors.
		assert.equal(await instance("send-rcon", "2", '/sc game.print("test")'), "");
		assert.match(await instance("send-rcon", "2", '/sc error("test error")'), /test error/);
		return;
	}
	// The answer proves that our command ran, and the next one that its error did not stop the server.
	assert.match(await instance("send-rcon", "1", "/relay-tell {}"), /string expected/);
	assert.equal((await instance("send-rcon", "1", "/relay-print still here")).trim(), "");
}

async function startGame(game, control) {
	const cwd = `${directory}/${game.name}`;
	await setup(cwd);
	const response = await fetch(`${url}api/host-pairing`, {
		method: "POST",
		headers: {"Content-Type": "application/json", Authorization: `Bearer ${control["ctl.controller_token"]}`},
		body: JSON.stringify({name: game.name}),
	});
	assert.equal(response.status, 200, "Host pairing failed");
	const {hostId, token} = await response.json();
	await writeFile(`${cwd}/config-host.json`, JSON.stringify({
		"host.id": hostId, "host.name": game.name, "host.controller_url": url,
		"host.controller_token": token, "host.factorio_directory": "/opt/factorio",
	}), {mode: 0o600});
	game.host = launch("host", cwd);
	await until(`host ${game.name}`, () => game.host.log.includes("Started host"));
	const id = String(game.id);
	await instance("create", game.name, "--id", id);
	const fields = {
		"factorio.version": version,
		"factorio.enable_save_patching": String(clientTest || game.id === 1),
		"factorio.game_port": String(34190 + game.id),
		"factorio.settings": JSON.stringify({
			visibility: {public: false, lan: false}, require_user_verification: false,
			autosave_interval: 0, auto_pause: false, allow_commands: "true",
		}),
		"chat_relay.channel_id": game.channel,
	};
	for (const [field, value] of Object.entries(fields)) {
		await instance("config", "set", id, field, value);
	}
	await instance("assign", id, String(hostId));
	await instance("save", "create", id);
	await instance("start", id);
	assert.match(await instance("send-rcon", id, "/players online"), /Online players/);
	process.stdout.write(`${game.name} running\n`);
}

// RCON enters the game's normal CHAT and SHOUT log paths. Alpha uses a patched save, Bravo does not.
async function checkPings() {
	const posts = () => events.filter(event => event.content?.includes("ping-test"));
	const expected = [];
	for (const game of games) {
		for (const prefix of ["", "/shout "]) {
			const sender = prefix ? "<server> (shout)" : "<server>";
			const text = "ping-test [gps=-23.5,18,nauvis] to [gps=1,2]";
			await instance("send-rcon", String(game.id), prefix + text);
			expected.push({
				channelId: game.channel,
				content: `[${game.name}] **\`${sender}\`**: ping-test 📍 Nauvis (-23.5, 18) to 📍 (1, 2)`,
			});
			await until(`GPS chat for ${game.name}`, () => posts().length >= expected.length, 10);
			assert.deepEqual(posts(), expected);
		}
	}
	await ctl("controller", "config", "set", "chat_relay.ping_coordinates", "as-typed");
	await instance("send-rcon", "1", "ping-test [gps=1,2]");
	await until("as-typed GPS", () => posts().length > expected.length, 10);
	expected.push({channelId: games[0].channel, content: "[Alpha] **`<server>`**: ping-test \\[gps=1,2\\]"});
	assert.deepEqual(posts(), expected);
	await ctl("controller", "config", "set", "chat_relay.ping_coordinates", "off");
	for (const game of games) {
		const start = events.length;
		const id = String(game.id);
		// The next chat line is a barrier for the same instance's ordered queue.
		await instance("send-rcon", id, "[gps=-23.5,18,nauvis] [gps=1,2]");
		await instance("send-rcon", id, "/shout ping-test meet [gps=1,2] here");
		const output = () => events.slice(start).filter(e => e.content?.includes("<server>"));
		await until("text without a pin", () => output().some(e => e.content.includes("ping-test")), 10);
		assert.deepEqual(output(), [{
			channelId: game.channel,
			content: `[${game.name}] **\`<server> (shout)\`**: ping-test meet here`,
		}]);
	}
	process.stdout.write("Verified GPS formatting, routing, As typed and Off on two headless games\n");
}

// Chat Relay ignores technologies that a script unlocks, so use a real lab and silo.
async function checkMilestones() {
	const templates = {rocket_launched: "Launch number {count}!", research_finished: "{technology} is done"};
	for (const [event, template] of Object.entries(templates)) {
		await ctl("controller", "config", "set", `chat_relay.template_${event}`, template);
	}
	const start = events.length;
	const posts = text => events.slice(start).filter(event => event.content?.includes(text));
	const built = await instance("send-rcon", "1", `/sc
		local surface, force = game.surfaces.nauvis, game.forces.player
		surface.request_to_generate_chunks({0, 0}, 3)
		surface.force_generate_chunk_requests()
		for _, entity in pairs(surface.find_entities({{-30, -30}, {30, 30}})) do entity.destroy() end
		local tiles = {}
		for x = -30, 30 do for y = -30, 30 do table.insert(tiles, {name = "concrete", position = {x, y}}) end end
		surface.set_tiles(tiles)
		local function build(name, x, y)
			return assert(surface.create_entity({name = name, position = {x, y}, force = force}), name)
		end
		build("electric-energy-interface", 0, 0)
		build("substation", 4, 0)
		build("lab", 8, 0).insert({name = "automation-science-pack", count = 50})
		local silo = build("rocket-silo", -8, 0)
		local automation = force.technologies.automation
		for _, technology in pairs(automation.prerequisites) do technology.researched = true end
		assert(force.add_research(automation), "research")
		silo.rocket_parts = silo.prototype.rocket_parts_required
		game.speed = 20
		rcon.print("built")`.replace(/\s+/g, " "));
	assert.match(built, /built/);
	const launchRocket = `/sc
		local silo = game.surfaces.nauvis.find_entities_filtered({name = "rocket-silo"})[1]
		rcon.print(silo.launch_rocket())`.replace(/\s+/g, " ");
	await until("rocket on the pad", async () => (await instance("send-rcon", "1", launchRocket)).includes("true"));
	await until("research", () => posts("is done").length, 60);
	await until("rocket launch", () => posts("Launch number").length, 60);
	assert.deepEqual([...posts("is done"), ...posts("Launch number")], [
		{channelId: games[0].channel, content: "Automation is done"},
		{channelId: games[0].channel, content: "Launch number 1!"},
	]);
	await instance("send-rcon", "1", "/sc game.speed = 1");
	process.stdout.write("Verified the variables of finished research and a rocket launch\n");
}

// Another plugin offers an event. Only the controller loads it, as a plugin without a game part would be.
async function checkProvider() {
	const start = events.length;
	const posts = () => events.slice(start).filter(event => event.content?.includes("built"));
	const end = (game, session) => ctl("controller", "config", "set", "session_stats.ended",
		JSON.stringify({instanceId: game.id, ...session}));
	const choose = choice => ctl("controller", "config", "set-prop", "chat_relay.plugin_notifications",
		"session_stats.session_ended", JSON.stringify(choice));
	const [alpha, bravo] = games;
	const warnings = () => events.slice(start).filter(event => event.content?.includes("Check "));
	await end(alpha, {player: "Off", built: 1, removed: 0});
	await choose({enabled: true, maintenance: false});
	await end(alpha, {player: "Ada", built: 1250, removed: 50, secret: "private"});
	await end(bravo, {player: "Bob_*", built: 3, removed: 5});
	await until("two announced sessions", () => posts().length >= 2, 10);
	assert.deepEqual(posts(), [
		{channelId: alpha.channel, content: "[Alpha] Ada built 1,250 and removed 50 (score 1,200)"},
		{channelId: bravo.channel, content: "[Bravo] Bob\\_\\* built 3 and removed 5 (score -2)"},
	]);
	await choose({enabled: false, maintenance: false});
	await end(alpha, {player: "Off again", built: 1, removed: 0});
	await wait(500);
	assert.equal(posts().length, 2);
	// Its author turned this one on. Nobody has saved a choice for it yet.
	assert.deepEqual(warnings(), [{channelId: bravo.channel, content: "[Bravo] Check Bob\\_\\*: removed 5"}]);
	process.stdout.write("Verified an event of another plugin: off, on, two servers and off again\n");
}

// A default must not undo an admin's Off when everything is read from disk again.
async function checkRestart(controller, start) {
	const setting = (field, value) => ctl("controller", "config", "set", field, value);
	await ctl("controller", "config", "set-prop", "chat_relay.plugin_notifications",
		"session_stats.mass_removal", JSON.stringify({enabled: false, maintenance: false}));
	await setting("chat_relay.message_template", "<{session_stats.nickname}{gone.name}> {content}");
	children.splice(children.indexOf(controller), 1);
	const stopped = new Promise(resolve => { controller.once("exit", resolve); });
	controller.kill("SIGTERM");
	await until("controller shutdown", () => controller.log.includes("Goodbye"));
	// The channel to the fake Discord keeps the process alive.
	controller.disconnect();
	await stopped;
	const next = start();
	await until("controller restart", () => next.log.includes("Started controller"));
	const before = events.length;
	await until("chat after the restart", async () => {
		await instance("send-rcon", "1", "restart-test").catch(() => {});
		return events.slice(before).some(event => event.content?.includes("restart-test"));
	});
	const first = events.length;
	const end = session => setting("session_stats.ended", JSON.stringify({instanceId: 1, ...session}));
	await end({player: "Eve", built: 0, removed: 9});
	await ctl("controller", "config", "set-prop", "chat_relay.plugin_notifications",
		"session_stats.session_ended", JSON.stringify({enabled: true, maintenance: false}));
	await end({player: "Eve", built: 1, removed: 9});
	const posts = () => events.slice(first).filter(event => event.content?.includes("Eve"));
	await until("the enabled event after the restart", () => posts().length, 10);
	assert.deepEqual(posts(), [{
		channelId: games[0].channel, content: "<Server \\*1\\*> Eve built 1 and removed 9 (score -8)",
	}]);
	process.stdout.write("Verified that Off outlives a restart, and a variable of another plugin\n");
}

const moderators = "200000000000000002";
const place = {guild: "123456789012345678", roles: [moderators], people: [], servers: [1, 2],
	enabled: true, allServers: true, parameters: []};
const commands = {
	online: {...place, description: "Show who is online", run: "/players online"},
	allow: {...place, description: "Add a player to the whitelist", run: "/whitelist add",
		parameters: [{name: "player", type: "player", description: "Who to add"}]},
};

// Two people, because one can only use three commands in a row.
const moderator = {id: "300000000000000003", roles: [moderators]};
const stranger = {id: "300000000000000004", roles: []};

/** Somebody uses a command in Discord. Resolves with what they see. */
async function useCommand(controller, server, name, values = {}, person = moderator) {
	const first = events.length;
	const user = {guild: place.guild, bot: false, ...person};
	controller.send({command: {name, user, userName: "Ada", server, values}});
	const answer = () => events.slice(first).find(event => event.answer);
	await until(`the answer to /${name}`, answer, 20);
	return answer().answer;
}

async function checkCommands(controller) {
	assert.match(await useCommand(controller, 1, "online"), /^```\nOnline players \(0\)/);
	assert.equal(await useCommand(controller, 1, "online", {}, stranger), "You cannot use this command.");
	assert.equal(await useCommand(controller, "all", "online", {}, {...stranger, admin: true}),
		"You cannot use this command.");
	assert.match(await useCommand(controller, "all", "online"), /Alpha:[^]*players \(0\)[^]*Bravo:[^]*players \(0\)/);
	await useCommand(controller, 1, "allow", {player: "Bob"});
	assert.match(await instance("send-rcon", "1", "/whitelist get"), /Bob/);
	assert.doesNotMatch(await instance("send-rcon", "2", "/whitelist get"), /Bob/);
	process.stdout.write("Verified commands from Discord\n");
}

async function run() {
	await setup(directory);
	await command("controller", "--create-config", "bootstrap", "create-admin", "tester");
	await command("controller", "bootstrap", "create-ctl-config", "tester");
	const control = JSON.parse(await readFile(`${directory}/config-ctl.json`));
	// Exercise an upgrade from the previous boolean As typed selection.
	const path = `${directory}/config-controller.json`;
	const config = JSON.parse(await readFile(path));
	config["chat_relay.ping_coordinates"] = false;
	config["chat_relay.discord_commands"] = commands;
	await writeFile(path, JSON.stringify(config));
	const startController = () => {
		const child = launch("controller", directory, ["--import", "/suite/discord.mjs"]);
		child.on("message", event => events.push(event));
		return child;
	};
	const controller = startController();
	await until("controller", () => controller.log.includes("Started controller"));
	assert.equal(JSON.parse(await ctl("chat-relay", "export")).controller.ping_coordinates, "as-typed");
	await ctl("controller", "config", "set", "chat_relay.ping_coordinates", "coordinates");
	await ctl("controller", "config", "set", "chat_relay.notify_autosaves", "true");
	await ctl("controller", "config", "set", "chat_relay.template_instance_status",
		"{instance_version} {instance_port} {instance_whitelist} {instance_modpack} {content}");
	await Promise.all(games.map(game => startGame(game, control)));
	await until("gateway", () => events.some(event => event.listening));
	if (clientTest) {
		const {checkTransfers} = await import("./client.mjs");
		return checkTransfers({games, instance, events, until});
	}
	for (const game of games) {
		const started = () => events.find(e => e.channelId === game.channel && e.content?.includes("STARTED"));
		await until(`startup notice for ${game.name}`, started, 10);
		assert.ok(started().content.startsWith(`${version} ${34190 + game.id} Open Base Game `),
			`Missing startup details for ${game.name}: ${started().content}`);
		await sendChat(controller, game, "Ada", `route-${game.name}`);
		await checkInjection(game, controller);
	}
	await checkCommands(controller);
	await checkProvider();
	await checkPings();
	await checkMilestones();
	const connections = () => events.filter(event => event.listening).length;
	const before = connections();
	controller.send("disconnect");
	await until("gateway reconnect", () => connections() > before);
	await sendChat(controller, games[1], "Ada", "reconnected");
	process.stdout.write("Routing verified. Waiting for Alpha's autosave.\n");
	await instance("send-rcon", "1", "/sc game.auto_save()");
	const autosaves = () => events.filter(e => e.content?.includes("_autosave"));
	await until("autosave notification", () => autosaves().length, 20);
	const saves = autosaves();
	assert.deepEqual(saves.map(e => e.channelId), [games[0].channel]);
	assert.match(saves[0].content, /_autosave\d+\.zip/);
	for (const game of games) { assert.equal(await deliveries(game), expectedDeliveries.get(game)); }
	process.stdout.write("Verified two-host routing, hostile messages, gateway recovery and autosave filename\n");

	// Change only this disposable game's next-start configuration. The running pack must still win.
	const packs = JSON.parse(await ctl("mod-pack", "list", "--output", "json"));
	const next = packs.find(pack => pack.name === "Space Age 2.1");
	assert.ok(next);
	await instance("config", "set", "1", "factorio.mod_pack_id", String(next.id));
	await ctl("controller", "config", "set", "chat_relay.message_template", "{instance_modpack} {content}");
	await instance("send-rcon", "1", "pack-test");
	const post = () => events.find(e => e.channelId === games[0].channel && e.content?.includes("pack-test"));
	await until("running pack after a config change", post, 10);
	assert.match(post().content, /^Base Game 2\.1 /);
	process.stdout.write("Verified running pack after changing the configured pack\n");
	await checkRestart(controller, startController);
}

try {
	await run();
} catch (error) {
	const safe = line => !/token|secret|password|authorization|eyJ/i.test(line);
	process.stderr.write(`${error.message.split("\n").filter(safe).slice(0, 6).join("\n")}\n`);
	for (const child of children) {
		process.stderr.write(`${child.log.split("\n").filter(safe)
			.filter(s => /error|warn|started|failed|relay/i.test(s))
			.slice(-8).map(line => line.slice(0, 200)).join("\n")}\n`);
	}
	process.exitCode = 1;
} finally {
	for (const child of children.reverse()) { child.kill("SIGTERM"); }
	setTimeout(() => process.exit(process.exitCode ?? 0), 5000).unref();
}
