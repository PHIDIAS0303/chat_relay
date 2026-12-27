import assert from "node:assert/strict";
import {mkdtemp, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {join} from "node:path";
import {test} from "node:test";
import {pathToFileURL} from "node:url";
import {CtlHooks, initialize, runCommand} from "@clusterio/ctl";
import {Controller, ControllerHooks, InstanceManager, InstanceRecord} from "@clusterio/controller";
import * as lib from "@clusterio/lib";

const library = "@solarcloud7/clusterio-asset-library";
const mode = process.argv[2];
const channel = "111111111111111111";
const guild = "222222222222222222";

function setupController(t, infos, relay) {
	lib.addPluginConfigFields(infos);
	lib.registerPluginMessages(infos);
	lib.registerPluginPermissions(infos);
	const config = new lib.ControllerConfig("controller");
	config.set("controller.database_directory", "database");
	config.set("controller.default_mod_pack_id", 42);
	config.set("chat_relay.default_channel_id", channel);
	const pack = {id: 42, name: "Synthetic", updatedAtMs: 1, isDeleted: false};
	const [a, b] = lib.VirtualConnector.makePair(new lib.Address(lib.Address.control, 1),
		new lib.Address(lib.Address.controller, 0));
	const control = new lib.Link(a);
	const server = new lib.Link(b);
	control.validateSent = true;
	server.validateSent = true;
	server.handle(lib.ControllerConfigGetRequest, async () => config.toRemote("control"));
	const problems = [];
	const record = message => problems.push(message);
	const logger = {verbose() {}, info() {}, warn: record, error: record, child() { return this; }};
	const hooks = new ControllerHooks(logger);
	t.after(() => hooks.shutdown.invoke());
	const instance = new InstanceRecord(new lib.InstanceConfig("controller"), "running");
	instance.config.set("instance.id", 1);
	instance.config.set("instance.name", "Synthetic");
	const [game, inbound] = lib.VirtualConnector.makePair(new lib.Address(lib.Address.instance, instance.id),
		new lib.Address(lib.Address.controller, 0));
	const player = new lib.Link(game);
	player.validateSent = true;
	const events = new lib.Link(inbound);
	const controller = {
		config, hooks, modPacks: new Map([[pack.id, pack]]),
		instanceConfigUpdated: Controller.prototype.instanceConfigUpdated,
		wsServer: {hostConnections: new Map()},
		handle: (type, handler) => (type.src === "instance" ? events : server).handle(type, handler),
	};
	const records = new lib.SubscribableDatastore();
	records.set(instance);
	controller.instances = new InstanceManager(records, controller);
	return {controller, logger, control, player, problems};
}

// Use the installed message schemas, link and instance manager. Two tabs reviewed the same empty override.
async function checkSettings(entry, control) {
	const {InstanceSettingsSaveRequest, ControllerSettingsSaveRequest} =
		await import(new URL("./lib/settingsMessages.js", entry));
	const field = "chat_relay.channel_id";
	const change = (expected, next) => control.send(new InstanceSettingsSaveRequest(1, {[field]: next},
		{[field]: expected}));
	assert.deepEqual(await change(null, channel), {[field]: channel});
	await assert.rejects(change(null, "off"), /Changed since your review: Synthetic/);
	const prefix = "chat_relay.in_game_prefix";
	const save = new ControllerSettingsSaveRequest({[prefix]: "[Test]"}, {[prefix]: "[discord]"});
	save.routes = [{instanceId: 1, expected: {[field]: null}}];
	await assert.rejects(control.send(save), /Changed since your review: Synthetic/);
	assert.deepEqual(await change(channel, ""), {[field]: null});
	assert.deepEqual(await control.send(save), {[prefix]: "[Test]"});
}

// Use the installed entry point, Clusterio's parser and a real link in both consumer installations.
async function checkTerminal(t, root, plugin, logger, control) {
	const directory = await mkdtemp("database/terminal-");
	t.after(() => rm(directory, {recursive: true, force: true}));
	const config = join(directory, "ctl.json");
	await writeFile(config, JSON.stringify({"ctl.controller_url": "http://controller.test/"}));
	const hooks = new CtlHooks(logger);
	const entry = await import(pathToFileURL(join(root, plugin.ctlEntrypoint)));
	await entry.default({hooks, plugin, logger});
	const print = t.mock.method(console, "log", () => {});
	async function run(...command) {
		const flags = ["--config", config, "--output", "json", "chat-relay", ...command];
		const {args, rootCommands, ctlConfig} = await initialize(flags, hooks, true);
		print.mock.resetCalls();
		await runCommand(args, rootCommands, {config: ctlConfig, send: message => control.send(message)});
		assert.equal(print.mock.callCount(), 1);
		return JSON.parse(print.mock.calls[0].arguments[0]);
	}
	assert.deepEqual(await run("icons", "packs"), []);
	assert.deepEqual(await run("commands", "list"), {});
	await assert.rejects(run("commands", "get", "/online"), /Command not found/);
	assert.deepEqual((await run("events", "list")).events, []);
	await assert.rejects(run("discord", "servers"), /lookup unavailable/);
	print.mock.restore();
}

test(`packed Chat Relay starts and sends text without exports (Asset Library ${mode})`, async t => {
	const name = "@phidias0303/chat_relay";
	const root = await realpath(join(import.meta.dirname, "node_modules", name));
	const entry = import.meta.resolve(name);
	const consumer = createRequire(entry);
	if (mode === "absent") {
		assert.throws(() => consumer.resolve(library), {code: "MODULE_NOT_FOUND"});
	} else {
		assert.equal(mode, "installed");
		assert.doesNotThrow(() => consumer.resolve(library));
	}
	const infos = await lib.loadPluginInfos(new Map([["chat_relay", root]]));
	assert.equal(infos.length, 1);
	const relay = await import(entry);
	for (const key of ["instanceEntrypoint", "ctlEntrypoint"]) {
		const plugin = await import(pathToFileURL(join(root, infos[0][key])));
		assert.equal(typeof plugin.default, "function", key);
	}
	const {controller, logger, control, player, problems} = setupController(t, infos, relay);
	const {loaded} = await lib.PluginLoader.load({
		type: "controller", installed: infos, load: infos, logger, context: {controller},
	});
	assert.ok(loaded.has(infos[0]));
	await checkTerminal(t, root, infos[0], logger, control);

	// Open the dashboard twice to cover both first load and subsequent requests.
	for (let i = 0; i < 2; i++) {
		assert.deepEqual(await control.send(new relay.IconPacksRequest()), []);
		const preview = await control.send(new relay.ImageExportRequest());
		assert.equal(preview.research, 0);
		assert.equal(preview.achievements, 0);
		assert.equal(preview.ironPlateIcon, undefined);
	}
	if (mode === "absent") {
		// An existing manifest cannot make a pack readable when the reader is missing.
		controller.modPacks.get(42).exportManifest = {assets: {
			metadata: `metadata.${"a".repeat(40)}.json`, spritesheet: `spritesheet.${"b".repeat(40)}.png`,
		}};
		assert.deepEqual(await control.send(new relay.IconPacksRequest()), []);
		assert.equal((await control.send(new relay.ImageExportRequest())).research, 0);
	}
	const {DiscordBot} = await import(new URL("./discord/bot.js", entry));
	t.mock.method(DiscordBot.prototype, "checkChannel", async () => ({verdict: "ok", place: {guildId: guild}}));
	const send = t.mock.method(DiscordBot.prototype, "send", async () => ({sent: 1}));
	await control.send(new relay.TestNotificationRequest("RESEARCH", null, channel, null, guild, "{content}"));
	assert.deepEqual(send.mock.calls.map(call => call.arguments), [
		[channel, "Mining productivity at level 6 has been researched -test"],
	]);
	player.send(new relay.ChatEvent("Synthetic", new Date().toISOString(), "Ada: \\[item=iron-plate\\]", "CHAT"));
	await t.waitFor(() => assert.equal(send.mock.callCount(), 2));
	const [destination, line, card] = send.mock.calls[1].arguments;
	assert.equal(destination, channel);
	assert.equal(line, "[Synthetic] Ada: Iron plate");
	assert.equal(card, undefined);
	// A 2.2 host still includes its own artwork. The announcement must survive validation without it.
	const achievement = {id: "getting-on-track", title: "Getting on track", icon: "iVBORw0KGgo="};
	const stamp = new Date().toISOString();
	player.send(new relay.ChatEvent("Synthetic", stamp, "Ada unlocked it", "ACHIEVEMENT", achievement));
	await t.waitFor(() => assert.equal(send.mock.callCount(), 3));
	assert.deepEqual(send.mock.calls[2].arguments.slice(0, 2), [channel, "[Synthetic] Ada unlocked it"]);
	assert.deepEqual(send.mock.calls[2].arguments[2], {
		id: achievement.id, title: achievement.title, description: undefined,
	});

	// A different pack selected for the next restart must not replace the running game's name.
	const instance = controller.instances.get(1);
	instance.config.set("factorio.version", "2.0.60");
	instance.config.set("factorio.game_port", 34197);
	instance.config.set("factorio.enable_whitelist", true);
	const template = "{instance_version} {instance_port} {instance_whitelist} {instance_modpack} {content}";
	const sample = () => control.send(new relay.TestNotificationRequest("INSTANCE", 1, channel, null, guild, template));
	await sample();
	assert.equal(send.mock.calls.at(-1).arguments[1],
		"2.0.60 34197 Whitelist Only Synthetic **INSTANCE Synthetic STARTED** -test");
	instance.factorioVersion = "2.0.77";
	instance.gamePort = 34200;
	player.send(new relay.ActiveModPackEvent("Loaded pack"));
	controller.config.set("chat_relay.message_template", template);
	await controller.hooks.instanceStatusChanged.invoke(instance, "unknown");
	player.send(new relay.ChatEvent("Ignored", new Date().toISOString(), "Ada: hello"));
	await t.waitFor(() => assert.equal(send.mock.callCount(), 5));
	assert.equal(send.mock.calls.at(-1).arguments[1], "2.0.77 34200 Whitelist Only Loaded pack Ada: hello");
	await sample();
	assert.equal(send.mock.calls.at(-1).arguments[1],
		"2.0.77 34200 Whitelist Only Loaded pack **INSTANCE Synthetic STARTED** -test");
	instance.status = "stopped";
	await controller.hooks.instanceStatusChanged.invoke(instance, "stopping");
	await t.waitFor(() => assert.equal(send.mock.callCount(), 7));
	assert.equal(send.mock.calls.at(-1).arguments[1],
		"2.0.77 34200 Whitelist Only Loaded pack **INSTANCE Synthetic STOPPED**");
	// Clusterio can retain the previous session's version and port on an inactive record.
	await sample();
	assert.equal(send.mock.calls.at(-1).arguments[1],
		"2.0.60 34197 Whitelist Only Synthetic **INSTANCE Synthetic STARTED** -test");
	await checkSettings(entry, control);
	assert.deepEqual(problems, ["[Chat Relay] Discord bot token not configured."]);
});

test("the packed contract kit reads another plugin without Discord or a controller", async () => {
	const {connect} = await import("@phidias0303/chat_relay/dist/node/contract.js");
	let send;
	const chatRelay = {events: {session_ended: {subscribe: given => { send = given; }, template: "{player} left"}}};
	const {events, calls, problems} = connect("statistics", {chatRelay});
	assert.deepEqual(events, ["session_ended"]);
	const instance = {id: 1, config: new lib.InstanceConfig("controller")};
	send(instance, {player: "Ada"});
	assert.deepEqual(calls.map(call => [call.event, call.instance === instance, call.data]), [
		["session_ended", true, {player: "Ada"}],
	]);
	assert.deepEqual(problems, []);
	send(1);
	assert.equal(calls.length, 1);
	assert.equal(problems.length, 1);
	assert.equal(connect("statistics", {chatRelay: {event: {}}}).problems.length, 1);
	// The types come through the same file. They need only one more.
	const root = await realpath(join(import.meta.dirname, "node_modules/@phidias0303/chat_relay/dist/node"));
	const types = await readFile(join(root, "contract.d.ts"), "utf8");
	assert.match(types, /export type \* from "\.\/lib\/pluginApi\.js"/);
	assert.deepEqual([...types.matchAll(/from "(.*?)"/g)].map(match => match[1]).filter(path => path.startsWith(".")),
		["./lib/pluginApi.js"]);
	assert.match(await readFile(join(root, "lib/pluginApi.d.ts"), "utf8"), /interface ChatRelay/);
});
