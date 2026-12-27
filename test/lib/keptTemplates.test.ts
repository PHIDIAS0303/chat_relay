import * as lib from "@clusterio/lib";
import {beforeEach, describe, expect, it} from "vitest";
import {TEMPLATE} from "../../lib/settings.js";
import {PLUGIN_TEMPLATES, storedTemplates} from "../../lib/pluginTemplates.js";
import {ControllerSettingsSaveRequest} from "../../lib/settingsMessages.js";
import migrate from "../../migration.js";
import {startController} from "../controller.js";
import {mockLogger} from "../logger.js";

const schema = "count:number,item:string";
const good = {
	"alpha.report": {schema, override: "Alpha sent {plugin.item}"},
	"zulu.report": {schema: "", override: "Zulu is done"},
};
const logger = mockLogger();
const logged = () => logger.warn.mock.calls.map(([line]) => String(line));

migrate({hooks: {controllerConfig: lib.ControllerConfig.pluginMigrations}, logger} as unknown as lib.MigrationContext);

/** Start from a config file as the controller does. Clusterio does not validate the values in it. */
const start = (saved: string | number | object | null) => (
	lib.ControllerConfig.fromJSON({[PLUGIN_TEMPLATES]: saved}, "controller")
);
function wording(config: lib.ControllerConfig) {
	const text = config.toJSON()[PLUGIN_TEMPLATES];
	return text === null ? null : JSON.parse(text as string);
}

beforeEach(() => { logger.warn.mockClear(); });

describe("Saved plugin templates after a restart", () => {
	it("keeps all other wording when one saved template is invalid", () => {
		const config = start(JSON.stringify({...good, "mike.report": {schema, override: "x".repeat(201)}}));
		expect(wording(config)).toEqual(good);

		config.stage("chat_relay.notify_autosaves", true, "control");
		config.commitStaging();
		expect(wording(config)).toEqual(good);
	});

	it("keeps templates that were typed into the file as an object instead of text", () => {
		expect(wording(start(good))).toEqual(good);
		expect(logged()).toEqual([]);
	});

	it("names each dropped template with the reason until the config is saved, and never logs its wording", () => {
		const config = start(JSON.stringify({
			...good,
			"mike.long": {schema, override: `private ${"x".repeat(200)}`},
			"mike.plain": {schema, override: "private words"},
			"mike.fields": {schema: "private:object", override: "private words"},
			"mike.extra": {schema, override: "{plugin.item}", note: "private note"},
		}));
		const lines = logged();
		expect(lines).toHaveLength(4);
		expect(lines.find(line => line.includes("mike.long"))).toContain("limited to 200 characters");
		expect(lines.find(line => line.includes("mike.plain"))).toContain("a variable from this plugin event");
		expect(lines.find(line => line.includes("mike.fields"))).toContain("Invalid plugin template schema");
		expect(lines.find(line => line.includes("mike.extra"))).toContain("Expected plugin.event");
		expect(lines.join()).not.toContain("private");

		// Until Clusterio saves the repaired config, each start names them again.
		logger.warn.mockClear();
		lib.ControllerConfig.fromJSON(config.toJSON(), "controller");
		expect(logged()).toEqual([]);
	});

	it("counts dropped entries whose name is not a plugin event, without repeating the name", () => {
		const row = good["zulu.report"];
		expect(wording(start(JSON.stringify({...good, "secret\nname": row, "Secret.Name": row})))).toEqual(good);
		expect(logged()).toHaveLength(1);
		expect(logged()[0]).toMatch(/\b2\b/);
		expect(logged()[0]).not.toMatch(/secret/i);
	});

	it("keeps the first 256 valid templates by name, and names the others", () => {
		const row = good["zulu.report"];
		const names = Array.from({length: 258}, (_, i) => `demo.event_${String(i).padStart(3, "0")}`);
		const saved = Object.fromEntries(names.toReversed().map(name => [name, row]));
		const config = start(JSON.stringify({...saved, "demo.broken": {schema, override: ""}}));
		expect(Object.keys(wording(config))).toEqual(names.slice(0, 256));
		const lines = logged();
		expect(lines).toHaveLength(3);
		for (const name of ["demo.broken", names[256], names[257]]) {
			expect(lines.filter(line => line.includes(name))).toHaveLength(1);
		}
	});

	it("says so when nothing can be read, and starts with the defaults", () => {
		for (const unreadable of ["{ private", "[]", "5", "null", 5]) {
			logger.warn.mockClear();
			expect(wording(start(unreadable))).toBeNull();
			expect(logged()).toHaveLength(1);
			expect(logged()[0]).not.toContain("private");
		}
	});

	it("leaves valid and empty settings as they are, without a log line", () => {
		const text = JSON.stringify(good, null, "\t");
		expect(start(text).get(PLUGIN_TEMPLATES)).toBe(text);
		expect(start(null).get(PLUGIN_TEMPLATES)).toBeNull();
		expect(lib.ControllerConfig.fromJSON({}, "controller").get(PLUGIN_TEMPLATES)).toBeNull();
		expect(logged()).toEqual([]);
	});
});

describe("A dashboard draft of plugin templates", () => {
	const typing = {"mike.report": {schema, override: "typing"}};
	const unreadable = {"mike.other": {schema: "item:object", override: "Other"}};

	it("keeps every row the editor can show, unfinished ones too, beside one it cannot read", () => {
		const draft = JSON.stringify({...good, ...typing, ...unreadable});
		expect(storedTemplates(draft, true)).toEqual({...good, ...typing});
	});

	it("is refused while one message is unfinished, so the saved wording of that message stays", async () => {
		const saved = JSON.stringify(good);
		const {controller, call, hooks} = await startController({settings: {[PLUGIN_TEMPLATES]: saved}});
		const expected = {[TEMPLATE]: controller.config.get(TEMPLATE), [PLUGIN_TEMPLATES]: saved};
		const draft = {
			"alpha.report": {schema, override: "New {plugin.item}"}, "zulu.report": {schema, override: "typing"},
		};
		await expect(call(new ControllerSettingsSaveRequest({[PLUGIN_TEMPLATES]: JSON.stringify(draft)}, expected)))
			.rejects.toThrow("Include {content} or a variable from this plugin event.");
		expect(controller.config.get(PLUGIN_TEMPLATES)).toBe(saved);
		await hooks.shutdown.invoke();
	});

	it("is refused, not saved without the row, when it began from a row that cannot be read", async () => {
		const saved = JSON.stringify(good);
		const {controller, call, hooks} = await startController({settings: {[PLUGIN_TEMPLATES]: saved}});
		const expected = {
			[TEMPLATE]: controller.config.get(TEMPLATE), [PLUGIN_TEMPLATES]: JSON.stringify({...good, ...unreadable}),
		};
		await expect(call(new ControllerSettingsSaveRequest({[PLUGIN_TEMPLATES]: saved}, expected))).rejects.toThrow();
		expect(controller.config.get(PLUGIN_TEMPLATES)).toBe(saved);
		await hooks.shutdown.invoke();
	});
});
