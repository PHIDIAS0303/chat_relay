import type {InstancePluginContext} from "@clusterio/host";
import {expect, it, vi} from "vitest";
import loadInstance from "../instance.js";
import {mockLogger} from "./logger.js";

async function start() {
	const hook = {attach: vi.fn()};
	const receive = vi.fn();
	const logger = mockLogger();
	await loadInstance({
		instance: {
			name: "Dev", status: "running", playersOnline: new Set(), config: {get: () => true}, handle: vi.fn(),
			sendTo: vi.fn(), server: {handle: receive, on: vi.fn(), dataPath: vi.fn()},
			hooks: {start: hook, output: hook, controllerConnectionEvent: hook, autosaveFinished: hook},
		},
		plugin: {name: "chat_relay"}, host: {connector: {connected: true}}, logger,
	} as unknown as InstancePluginContext);
	const [[, event]] = receive.mock.calls;
	return {event, written: () => logger.warn.mock.calls.flat()};
}

it("logs once per kind which part of a game event is invalid, but not its content", async () => {
	const {event, written} = await start();
	await event({kind: "ROCKET", count: 0});
	await event({kind: "ROCKET", count: "secret"});
	await event({kind: "DEATH", player: "Ada", cause: {secret: 1}});
	await event({kind: "ROCKET", count: 1});
	const prefix = "[Chat Relay] Ignored an invalid";
	expect(written()).toEqual([
		`${prefix} ROCKET event from the save. Reason: /count, Expected integer to be greater or equal to 1`,
		`${prefix} DEATH event from the save. Reason: /cause, Expected string`,
	]);
});

it("logs one line for all game events of a kind it does not know", async () => {
	const {event, written} = await start();
	for (const invalid of [null, "secret", {kind: "SECRET"}, {kind: {}}, {}]) { await event(invalid); }
	expect(written()).toEqual(["[Chat Relay] Ignored an invalid event from the save. Reason: unknown kind"]);
});
