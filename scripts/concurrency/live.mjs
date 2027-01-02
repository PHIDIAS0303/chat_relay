// Separate operator entry point. No test in CI selects a running stack or reads its credentials.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {homedir} from "node:os";
import {dirname, join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {chromium} from "@playwright/test";
import * as lib from "@clusterio/lib";
import client from "@clusterio/ctl/package.json" with {type: "json"};
import {controller, execute, inspectController, verify} from "../local.mjs";
import {persistedPrefix} from "./persisted.mjs";
import {checkPrefix, liveMode, PrefixCheckError} from "./prefix.mjs";
import {original, prefix, prefixConflict} from "./settings.mjs";

// An independent control connection checks what was stored and restores only this run's prefix.
async function runCheck(mode, directory, {origin, token, digest, persisted, waitForSave}, Save) {
	assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Expected a loopback controller");
	class Connector extends lib.WebSocketClientConnector {
		register() {
			this.sendHandshake(new lib.MessageRegisterControl(new lib.RegisterControlData(token, client.version)));
		}
	}
	const connector = new Connector(origin, 2);
	const control = new lib.Link(connector);
	async function bounded(request) {
		let timer;
		try {
			const timeout = new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Error("Controller timed out")), 10000);
			});
			return await Promise.race([request, timeout]);
		} finally {
			clearTimeout(timer);
		}
	}
	const config = () => bounded(control.send(new lib.ControllerConfigGetRequest()));
	const read = async () => (await config())[prefix];
	const restore = current => bounded(control.send(new Save({[prefix]: original}, {[prefix]: current})));
	async function exercise(first, second) {
		const browser = await chromium.launch();
		try {
			const seen = await prefixConflict(browser, {origin, token}, {late: true, first, second, read});
			const refused = {label: "prefix", result: "responseError"};
			const accepted = {label: "prefix", result: "response"};
			assert.deepEqual(seen.refused, {draft: second, writes: {a: [accepted], b: [refused]}, stored: first});
			assert.deepEqual(seen.reviewed.b, [first, second].map(value => JSON.stringify(value)));
			assert.deepEqual(seen.confirmed, {writes: {a: [accepted], b: [refused, accepted]}, stored: second});
		} finally {
			await browser.close();
		}
	}
	try {
		await bounded(connector.connect());
		if (mode === "--live" && !(Number((await config())["controller.autosave_interval"]) > 0)) {
			throw new PrefixCheckError("The check needs controller autosave. No changes made.");
		}
		return await checkPrefix(directory, mode, {digest, read, restore, persisted, waitForSave, exercise});
	} finally {
		await connector.close(lib.ConnectionClosed.NormalClosure, "Test finished");
	}
}

// Only the CLI below can target the live stack. Rehearsals require the test's own listening server.
export async function rehearse(mode, {controller: local, origin, token}, Save) {
	const {port} = local.httpServer.address();
	assert(port !== 8080 && origin === `http://127.0.0.1:${port}`);
	const {filepath} = local.config;
	if (mode === "--live") { await local.config.save(true); }
	return runCheck(mode, dirname(filepath), {
		origin, token, digest: "0".repeat(64),
		persisted: () => persistedPrefix(filepath),
		waitForSave: () => local.saveData(),
	}, Save);
}

async function main() {
	const mode = liveMode(process.argv.slice(2), process.env);
	const {digest} = mode === "--recover" ? inspectController() : await verify({empty: true});
	const {ControllerSettingsSaveRequest} = await import("../../dist/node/lib/settingsMessages.js");
	lib.logger.silent = true;
	lib.Link.register(ControllerSettingsSaveRequest);
	const token = execute(controller, ["cat", "/clusterio/tokens/config-control.json"], undefined,
		"local controller access")["ctl.controller_token"];
	assert(typeof token === "string" && token.length);
	const probe = await readFile(new URL("./persisted.mjs", import.meta.url));
	const receipt = await runCheck(mode, join(homedir(), ".chat-relay", "live"), {
		origin: "http://127.0.0.1:8080", token, digest,
		persisted: () => execute(controller, ["node", "--input-type=module", "-"], probe, "the saved prefix"),
		waitForSave(attempt) {
			if (attempt === 0) { process.stdout.write("Waiting for the controller to save the restored prefix.\n"); }
			return wait(2500);
		},
	}, ControllerSettingsSaveRequest);
	const result = receipt ? `Original prefix verified in memory and on disk. Receipt ${receipt}` : "No pending check.";
	process.stdout.write(`${result}\n`);
}

if (import.meta.main) {
	main().catch(error => {
		// Browser and control failures can include page contents. Never forward them.
		const message = error instanceof PrefixCheckError ? error.message
			: "Check localhost and inspect the settings. Use --recover if a run was interrupted.";
		process.stderr.write(`${message}\n`);
		process.exitCode = 1;
	});
}
