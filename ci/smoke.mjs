import assert from "node:assert/strict";
import {readFile, realpath, stat} from "node:fs/promises";
import {dirname, join} from "node:path";
import {pathToFileURL} from "node:url";
import {loadPluginInfos} from "@clusterio/lib";
import {loadModules} from "@clusterio/host/dist/node/src/patch.js";
import source from "./source.json" with {type: "json"};

const root = await realpath(join("node_modules", source.name));
const [info] = await loadPluginInfos(new Map([["chat_relay", root]]));
assert.ok(info, "Clusterio did not load Chat Relay");
const installed = JSON.parse(await readFile(info.packagePath, "utf8"));
assert.equal(installed.name, source.name);
assert.equal(info.version, source.version);
const modules = await loadModules([info]);
const relay = modules.get("chat_relay");
assert.ok(relay, "Missing Chat Relay save module");
assert.deepEqual(relay.info.load, ["events.lua", "commands.lua"]);
assert.ok(relay.files.get("modules/chat_relay/events.lua")?.length, "Missing player event handlers");
assert.ok(relay.files.get("modules/chat_relay/commands.lua")?.length, "Missing print commands");
for (const key of ["controllerEntrypoint", "instanceEntrypoint", "ctlEntrypoint"]) {
	const entry = await import(pathToFileURL(join(root, info[key])).href);
	assert.equal(typeof entry.default, "function", key);
}

assert.ok(info.routes.includes("/chat_relay"));
const web = dirname(info.webStaticPath);
const manifest = JSON.parse(await readFile(join(web, "manifest.json"), "utf8"));
assert.match(manifest.main, /^static\/[\w.-]+\.js$/);
const bundle = await stat(join(web, manifest.main));
assert.ok(bundle.isFile() && bundle.size > 0, "Empty dashboard bundle");
process.stdout.write(`Loaded ${installed.name}@${info.version} and verified ${manifest.main}\n`);
