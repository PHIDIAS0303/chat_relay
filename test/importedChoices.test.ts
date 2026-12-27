import * as lib from "@clusterio/lib";
import {describe, expect} from "vitest";
import migrate from "../migration.js";
import {controllerConfig} from "./controller.js";
import {importSeed, runCtl} from "./ctlHost.js";
import {CHAT} from "./controllerFixtures.js";
import {it} from "./demoPlugin.js";
import {mockLogger} from "./logger.js";

/* What an import does to the plugin events, as promised in docs/seeding.md: omitted settings are unchanged. */

const FIELD = "chat_relay.plugin_notifications";
const off = {enabled: false, maintenance: false};
const chat = {enabled: true, maintenance: false};
const maintenance = {enabled: true, maintenance: true};
const nothing = {dryRun: false, changes: []};
const changed = {dryRun: false, changes: [`controller/${FIELD}`]};

describe("Importing plugin events", () => {
	it.for([[{}], [null]])("keeps an event off that an admin turned off, for a seed with %j", async (
		[mentioned], {startWithDemo},
	) => {
		const {controller, found} = await startWithDemo({
			settings: {[FIELD]: {"demo.found": off}}, event: {defaults: {enabled: true}},
		});
		const printed = await importSeed(controller.config, {plugin_notifications: mentioned});
		expect(await found()).toEqual([]);
		expect(printed).toEqual(nothing);
		// The seed does win for an event that it mentions.
		expect(await importSeed(controller.config, {plugin_notifications: {"demo.found": chat}})).toEqual(changed);
		expect(await found()).toEqual([{channel: CHAT, text: "Found it"}]);
	});

	it("turns an event off that nobody decided about and that starts on by default", async ({startWithDemo}) => {
		const {controller, found} = await startWithDemo({event: {defaults: {enabled: true}}});
		expect(await found()).toHaveLength(1);
		expect(await importSeed(controller.config, {plugin_notifications: {"demo.found": off}})).toEqual(changed);
		expect(await found()).toEqual([]);
	});

	it("saves only the events in the seed, nothing with --dry-run, and nothing the second time", async () => {
		const saved = {"demo.kept": off, "demo.moved": maintenance};
		const config = controllerConfig({[FIELD]: saved});
		const seed = {plugin_notifications: {"demo.moved": chat, "demo.added": off}};
		expect(await importSeed(config, seed, {dryRun: true})).toEqual({...changed, dryRun: true});
		expect(config.get(FIELD)).toEqual(saved);
		expect(await importSeed(config, seed)).toEqual(changed);
		expect(config.get(FIELD)).toEqual({"demo.kept": off, "demo.moved": chat, "demo.added": off});
		expect(await importSeed(config, seed)).toEqual(nothing);
	});

	it("keeps what another admin saves for a different event during the import", async () => {
		const config = controllerConfig({[FIELD]: {"demo.kept": chat}});
		const read = () => {
			const seen = config.toRemote("control");
			config.setProp(FIELD, "demo.kept", off);
			return seen;
		};
		await importSeed(config, {plugin_notifications: {"demo.added": chat}}, {read});
		expect(config.get(FIELD)).toEqual({"demo.kept": off, "demo.added": chat});
	});

	it("refuses a seed that needs more places than are left, also with --dry-run", async () => {
		const events = (name: string, count: number) => (
			Object.fromEntries(Array.from({length: count}, (_, i) => [`${name}.event_${i}`, chat]))
		);
		const config = controllerConfig({[FIELD]: events("demo", 200)});
		for (const dryRun of [true, false]) {
			await expect(importSeed(config, {plugin_notifications: events("other", 57)}, {dryRun}))
				.rejects.toThrow(new lib.CommandError(
					"The saved and imported plugin notifications need 257 places. There are 256.",
				));
		}
		expect(config.get(FIELD)).toEqual(events("demo", 200));
		expect(await importSeed(config, {plugin_notifications: events("other", 56)})).toEqual(changed);
	});

	it("saves other settings in the same file too", async () => {
		const config = controllerConfig();
		const seed = {default_channel_id: CHAT, plugin_notifications: {"demo.added": chat}};
		expect(await importSeed(config, seed)).toMatchObject({changes: expect.arrayContaining([
			"controller/chat_relay.default_channel_id", `controller/${FIELD}`,
		])});
		expect([config.get("chat_relay.default_channel_id"), config.get(FIELD)]).toEqual([CHAT, {"demo.added": chat}]);
	});

	it("works after a start with a broken entry, which is off from then on", async () => {
		controllerConfig();
		const logger = mockLogger();
		migrate({
			hooks: {controllerConfig: lib.ControllerConfig.pluginMigrations}, logger,
		} as unknown as lib.MigrationContext);
		const file = {[FIELD]: {"demo.broken": {...chat, sound: "x"}, "demo.kept": chat}};
		const config = lib.ControllerConfig.fromJSON(file, "controller");
		await importSeed(config, {default_channel_id: CHAT, plugin_notifications: {"demo.added": chat}});
		expect(config.get(FIELD)).toEqual({"demo.added": chat, "demo.broken": off, "demo.kept": chat});
		expect(config.get("chat_relay.default_channel_id")).toBe(CHAT);
		expect(logger.warn.mock.calls[0]).toEqual([
			"[Chat Relay] Turned off the plugin event demo.broken, because its saved choice is invalid",
		]);
	});

	it("leaves a way to forget every choice", async () => {
		const config = controllerConfig({[FIELD]: {"demo.kept": off}});
		expect(await runCtl(config, "set", {field: "plugin-notifications", value: "clear"})).toEqual(changed);
		expect(config.get(FIELD)).toEqual({});
	});
});
