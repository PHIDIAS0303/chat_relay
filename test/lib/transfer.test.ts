import {ControllerConfig} from "@clusterio/lib";
import {describe, expect, it} from "vitest";
import {DEFAULT_TEMPLATE, MAX_TEMPLATE_LENGTH, NOTICE_KINDS, NOTICES, plugin} from "../../index.js";
import {
	CONTROLLER_FIELDS, DEFAULT_CHANNEL, INSTANCE_CHANNEL, INVITE, PLAYER_CHAT, TEMPLATE, TOKEN,
	auditChange, batches, wireOf,
} from "../../lib/settings.js";
import {exportSettings, parseSeed, parseSettings, resolveOwner} from "../../lib/transfer.js";

const id = "1234567890123456789";
const instances = [{id: 2, name: "Dev One"}];

describe("Chat Relay settings transfer", () => {
	it.each(NOTICE_KINDS)("round trips only the %s template and lets operators clear it", kind => {
		const field = NOTICES[kind].templateField;
		const key = field.slice("chat_relay.".length);
		const value = "{host_name}\n**{content}**".padEnd(MAX_TEMPLATE_LENGTH, ".");
		const edits = parseSettings(null, {[key.replaceAll("_", "-")]: value}, true);
		expect(batches(edits).get(null)).toEqual({[field]: value});
		expect(exportSettings(null, {[field]: value})[key]).toBe(value);
		const reset = parseSeed({version: 1, controller: {[key]: null}}, []);
		expect(batches(reset).get(null)).toEqual({[field]: ""});
		expect(parseSettings(null, {[key]: "clear"}, true)).toEqual(reset);
		for (const bad of [`${value}!`, "{instance_name}", false]) {
			expect(() => parseSettings(null, {[key]: bad})).toThrow();
			expect(exportSettings(null, {[field]: bad})[key]).toBeNull();
		}
	});

	it("round trips a player override at the limit and clears it without replacing the shared template", () => {
		class RelayConfig extends ControllerConfig {
			static override fieldDefinitions = {...ControllerConfig.fieldDefinitions, ...plugin.controllerConfigFields};
		}
		const config = new RelayConfig("controller", {[TEMPLATE]: "Shared {content}"});
		const value = "{user} > {content}".padEnd(MAX_TEMPLATE_LENGTH, "!");
		const edits = parseSettings(null, {"player-chat-template": value}, true);
		config.set(PLAYER_CHAT, wireOf(edits[0]));
		expect(exportSettings(null, config.toJSON()).player_chat_template).toBe(value);
		expect(parseSeed({version: 1, controller: {player_chat_template: value}}, [])).toEqual(edits);
		const clear = parseSettings(null, {"player-chat-template": "clear"}, true);
		config.set(PLAYER_CHAT, wireOf(clear[0]));
		expect(exportSettings(null, config.toJSON())).toMatchObject({
			player_chat_template: null, message_template: "Shared {content}",
		});
		expect(parseSeed({version: 1, controller: {message_template: "{content}"}}, []))
			.toEqual([{owner: null, field: TEMPLATE, value: "{content}"}]);
		for (const bad of [`${value}!`, "{user}", true]) {
			expect(() => parseSettings(null, {player_chat_template: bad})).toThrow();
			expect(exportSettings(null, {[PLAYER_CHAT]: bad}).player_chat_template).toBeNull();
		}
	});

	it("never transfers the bot identity or its local icon journal", () => {
		const privateFields = {"chat_relay.application_id": id, "chat_relay.icon_registry": {icons: ["pending"]}};
		expect(exportSettings(null, privateFields)).toEqual(exportSettings(null, {}));
		for (const [key, value] of Object.entries(privateFields)) {
			expect(() => parseSeed({version: 1, controller: {[key]: value}}, [])).toThrow(/Unknown/);
		}
	});

	it("loads the research announcement and routing independently of old icon preferences", () => {
		class RelayConfig extends ControllerConfig {
			static override fieldDefinitions = {...ControllerConfig.fieldDefinitions, ...plugin.controllerConfigFields};
		}
		const saved = {
			"chat_relay.show_research_icons": false, "chat_relay.show_quality_badges": false,
			"chat_relay.notify_research_finished": true,
			"chat_relay.maintenance_research_finished": true, [DEFAULT_CHANNEL]: id,
		};
		const loaded = new RelayConfig("controller", saved);
		expect(loaded.toJSON()).toMatchObject(saved);
		const exported = exportSettings(null, loaded.toJSON());
		expect(exported).toMatchObject({
			notify_research_finished: true, maintenance_research_finished: true, default_channel_id: id,
		});
		expect(exported).not.toHaveProperty("show_research_icons");
		expect(exported).not.toHaveProperty("show_quality_badges");
		expect(plugin.controllerConfigFields).not.toHaveProperty(["chat_relay.show_quality_badges"]);
	});

	it.each(["show_research_icons", "show_quality_badges"])("ignores %s in old controller seeds only", field => {
		const controller = {[field]: false, notify_research_finished: false};
		expect(parseSeed({version: 1, controller}, [])).toEqual([
			{owner: null, field: "chat_relay.notify_research_finished", value: false},
		]);
		expect(parseSeed({version: 1, controller: {[field]: true}}, [])).toEqual([]);
		expect(() => parseSettings(null, controller, true)).toThrow(/Unknown/);
		expect(() => parseSettings(null, {[field.replaceAll("_", "-")]: "on"}, true)).toThrow(/Unknown/);
		expect(() => parseSettings(2, controller)).toThrow(/Unknown/);
	});

	it("keeps player deaths and achievements independent across CLI and JSON settings", () => {
		const edits = parseSettings(null, {"notify-player-deaths": "off", "maintenance-achievements": "on"}, true);
		expect(batches(edits).get(null)).toEqual({
			"chat_relay.notify_player_deaths": "false", "chat_relay.maintenance_achievements": "true",
		});
		const controller = {notify_player_deaths: false, maintenance_achievements: true};
		expect(parseSeed({version: 1, controller}, [])).toEqual(edits);
	});
	it("reads old exports without restoring obsolete debug settings", () => {
		const controller = {notify_debug: false, maintenance_debug: true, default_channel_id: id};
		expect(parseSeed({version: 1, controller}, [])).toEqual([{owner: null, field: DEFAULT_CHANNEL, value: id}]);
		expect(exportSettings(null, controller)).not.toHaveProperty("notify_debug");
		expect(() => parseSettings(null, controller, true)).toThrow(/Unknown/);
	});
	it("round trips every dashboard setting without the token or unrelated config", () => {
		const config: Record<string, unknown> = {[TOKEN]: "secret", "controller.name": "irrelevant"};
		for (const field of CONTROLLER_FIELDS) {
			config[field] = plugin.controllerConfigFields![field].initialValue ?? null;
		}
		config[DEFAULT_CHANNEL] = id;
		const controller = exportSettings(null, config);
		expect(JSON.stringify(controller)).not.toMatch(/secret|irrelevant|token/);
		const settings = exportSettings(4, {[INSTANCE_CHANNEL]: "off"});
		const seed = {version: 1, controller, instances: [{id: 4, name: "Dev One", settings}]};
		const writes = batches(parseSeed(JSON.parse(JSON.stringify(seed)), instances));
		// New options at their default are omitted from a legacy export.
		expect(Object.keys(writes.get(null)!)).toHaveLength(CONTROLLER_FIELDS.length - 5);
		expect(writes.get(null)![DEFAULT_CHANNEL]).toBe(id);
		expect(writes.get(2)![INSTANCE_CHANNEL]).toBe("off");
	});

	it.each([
		["without {content}", "{instance_name}"],
		["that is too long", "{content}".padEnd(MAX_TEMPLATE_LENGTH + 1, "!")],
	])(
		"refuses to save a message template %s, and exports the default for a config that has it", (_, value) => {
			expect(() => wireOf({owner: null, field: TEMPLATE, value})).toThrow();
			expect(() => parseSettings(null, {message_template: value}, true)).toThrow();
			const config: Record<string, unknown> = {};
			for (const field of CONTROLLER_FIELDS) {
				config[field] = plugin.controllerConfigFields![field].initialValue ?? null;
			}
			config[TEMPLATE] = value;
			const controller = exportSettings(null, config);
			expect(controller.message_template).toBe(DEFAULT_TEMPLATE);
			const edits = parseSeed({version: 1, controller}, []);
			expect(batches(edits).get(null)![TEMPLATE]).toBe(DEFAULT_TEMPLATE);
			expect(config[TEMPLATE]).toBe(value);
		},
	);

	it("round trips multiline templates through JSON and staged controller writes", () => {
		const key = "chat_relay.message_template";
		const controller = {message_template: "{utctime:T} UTC - {datetime}\r\n[{instance_name}] {content}"};
		const seed = JSON.parse(JSON.stringify({version: 1, controller}));
		const config = batches(parseSeed(seed, [])).get(null)!;
		expect(config[key]).toBe("{utctime:T} UTC - {datetime}\n[{instance_name}] {content}");
		expect(exportSettings(null, config).message_template).toBe(config[key]);
	});

	it("keeps an absent provider's choices across settings transfer and validates every key before writing", () => {
		const choices = {"surface_export.export_finished": {enabled: true, maintenance: false}};
		const field = "chat_relay.plugin_notifications";
		const controller = exportSettings(null, {[field]: choices});
		expect(controller.plugin_notifications).toEqual(choices);
		const edits = parseSeed({version: 1, controller: {plugin_notifications: choices}}, []);
		expect(parseSettings(null, {"plugin-notifications": JSON.stringify(choices)}, true)).toEqual(edits);
		expect(JSON.parse(batches(edits).get(null)![field])).toEqual(choices);
		for (const key of ["chat_relay.chat", "bad", "a.b.c", "constructor.name", "A.1"]) {
			expect(() => parseSettings(null, {plugin_notifications: {[key]: Object.values(choices)[0]}})).toThrow();
		}
		expect(() => parseSettings(null, {plugin_notifications: {"foo.job": {enabled: "false"}}})).toThrow();
		expect(exportSettings(null, {[field]: {"foo.job": {enabled: "false"}}}).plugin_notifications)
			.toEqual({"foo.job": {enabled: false, maintenance: false}});
		expect(() => parseSettings(1, {plugin_notifications: choices})).toThrow();
	});

	it("accepts partial seeds and CLI shorthand", () => {
		const edits = parseSeed({version: 1, controller: {notify_autosaves: true}}, []);
		expect(parseSettings(null, {"notify-autosaves": "on"}, true)).toEqual(edits);
		expect(batches(edits).get(null)).toEqual({"chat_relay.notify_autosaves": "true"});
		expect(parseSettings(2, {channel_id: "clear"}, true)[0].value).toBeNull();
	});

	it.each([
		["of a later version", {version: 3}],
		["with an unknown part", {version: 1, unknown: true}],
		["that holds the bot token", {version: 1, controller: {discord_bot_token: "no"}}],
		["with a channel ID as a number", {version: 1, controller: {default_channel_id: Number(id)}}],
		["with a template without {content}", {version: 1, controller: {message_template: "oops"}}],
		["with a switch as text", {version: 1, controller: {notify_autosaves: "false"}}],
		["for a server that does not exist", {version: 1, instances: [{name: "missing", settings: {}}]}],
		["that names a server twice", {
			version: 1, instances: [{id: 2, settings: {}}, {name: "Dev One", settings: {}}],
		}],
	])("refuses an import %s", (_problem, seed) => {
		expect(() => parseSeed(seed, instances)).toThrow();
	});

	it("rejects ambiguous names and mismatched IDs", () => {
		const both = [...instances, {id: 3, name: "Dev One"}];
		expect(() => resolveOwner(both, "Dev One")).toThrow();
		expect(() => resolveOwner(both, "Another", 2)).toThrow();
		expect(resolveOwner(both, "Dev One", 2)).toBe(2);
	});
});

describe("controller settings log", () => {
	it.each([TOKEN, INVITE])("masks both values of %s", field => {
		const line = auditChange("Controller", field, "new-secret", "old-secret")!;
		expect(line).not.toContain("secret");
		expect(JSON.parse(line)).toMatchObject({before: "Configured", after: "Replaced"});
	});
	it("logs only actual plugin changes and escapes line breaks", () => {
		expect(auditChange("One", "instance.name", "b", "a")).toBeNull();
		expect(auditChange("One", INSTANCE_CHANNEL, id, id)).toBeNull();
		const line = auditChange("Dev\nOne", INSTANCE_CHANNEL, id, null)!;
		expect(line).not.toContain("\n");
		expect(JSON.parse(line)).toMatchObject({owner: "Dev\nOne", before: "Inherit", after: id});
	});
});
