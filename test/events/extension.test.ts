import {Check as matches} from "@sinclair/typebox/value";
import {expect, vi} from "vitest";
import {ChatEvent, LayeredTestRequest, NOTICE_KINDS, NOTICES} from "../../index.js";
import {instanceValues} from "../../lib/chatMessages.js";
import {createCatalog, descriptor} from "../../lib/events/catalog.js";
import {MessageTemplate} from "../../lib/messages.js";
import {exampleMessage, previewEvents, sampleValues, testEvents} from "../../lib/samples.js";
import {DEFAULT_MAINTENANCE, SEPARATE_MAINTENANCE, TEMPLATE, keyOf, valuesOf} from "../../lib/settings.js";
import {controllerSettingsRequest} from "../../lib/settingsSave.js";
import {analyzeTemplate, togglePlaceholder} from "../../lib/templateEditor.js";
import {encodeOverride} from "../../lib/templateMode.js";
import {editableBody, pickerFields, TEMPLATE_KINDS} from "../../lib/templates.js";
import {exportSettings, parseSettings} from "../../lib/transfer.js";
import {fromInstance} from "../controller.js";
import {CHAT, GUILD, it, NOW, OTHER} from "../controllerFixtures.js";
import {settled} from "../settled.js";
import {labReading} from "./labReading.js";

// Clusterio constructs its schemas at startup. Change only the registration list before those imports run.
vi.mock("../../lib/events/definitions.js", async importOriginal => {
	const {definitions} = await importOriginal<typeof import("../../lib/events/definitions.js")>();
	const {labReading: extra} = await import("./labReading.js");
	return {definitions: [...definitions, extra]};
});

const kind = NOTICE_KINDS.find(id => String(id) === labReading.id)!;
const layout = "Lab | {content}";

it("projects one new notice into the catalog, editor and both menus", () => {
	expect(TEMPLATE_KINDS).toHaveLength(14);
	expect(kind).toBe("LAB_READING");
	expect(NOTICES[kind]).toMatchObject({
		field: "chat_relay.notify_lab_reading", maintenanceField: "chat_relay.maintenance_lab_reading",
		bothField: "chat_relay.both_lab_reading", templateField: "chat_relay.template_lab_reading",
	});
	expect(descriptor(kind).fields.degrees.example).toBe("0");
	expect(descriptor(kind).sample).toBe("Ada recorded 0 °C");
	expect(editableBody(kind)).toBe(labReading.template);
	expect(pickerFields(kind)).toEqual(["user", "degrees"]);
	expect(analyzeTemplate("{degrees}", kind)).toMatchObject({problem: undefined, unknown: []});
	expect(analyzeTemplate("{degrees}", "JOIN").unknown).toEqual(["{degrees}"]);
	expect(analyzeTemplate("{count}", kind).problem).toBe("Include {content}, {user} or {degrees}.");
	for (const menu of [previewEvents, testEvents]) {
		expect(menu).toContainEqual({value: kind, label: "Lab reading"});
	}
});

it("validates the new wire field and keeps controller-only events off the instance link", () => {
	const frame = {instance_name: "Nauvis", datetime: NOW.toISOString(), message: "original", kind};
	expect(matches(ChatEvent.jsonSchema, {...frame, values: {degrees: 0}})).toBe(true);
	expect(matches(ChatEvent.jsonSchema, {...frame, values: {degrees: "0"}})).toBe(false);
	const {wire} = labReading;
	expect(() => instanceValues([labReading, {wire: {player: wire.degrees}}])).toThrow(/Conflicting.*player/);
	for (const local of ["HOST", "INSTANCE", "TRANSFER", "RECONNECT", "UNKNOWN"]) {
		expect(matches(ChatEvent.jsonSchema, {...frame, kind: local})).toBe(false);
	}
});

it("saves the editor draft, restarts and delivers the preview to the selected channels", async ({start, bot}) => {
	const {field, templateField, maintenanceField, bothField} = NOTICES[kind];
	let cluster = await start({[TEMPLATE]: layout, [SEPARATE_MAINTENANCE]: true, [DEFAULT_MAINTENANCE]: OTHER});
	const save = async (fields: Record<string, string>) => {
		const saved = new Map(valuesOf(null, cluster.controller.config.toRemote("control")));
		const request = controllerSettingsRequest(fields, (owner, key) => saved.get(keyOf(owner, key)) ?? null)!;
		await cluster.call(request);
	};
	const post = async (values?: object) => {
		bot.send.mockClear();
		const event = ChatEvent.fromJSON(JSON.parse(JSON.stringify({
			instance_name: "Nauvis", datetime: NOW.toISOString(), message: "old host", kind, values,
		})));
		await cluster.call(event, fromInstance(1));
		await settled();
		return bot.send.mock.calls.map(([channel, message]) => [channel, message]);
	};
	const preview = (own: string | null) => exampleMessage(kind, "Nauvis", MessageTemplate.forEvent(
		kind, layout, own, {mode: "preview", values: sampleValues(kind)},
	), 0);
	const sample = labReading.example.data;
	expect(cluster.controller.config.get(maintenanceField)).toBe(true);
	expect(cluster.controller.config.get(bothField)).toBe(false);
	expect(await post(sample)).toEqual([]);
	await save({[field]: "true"});
	expect(preview(null)).toBe("Lab | Ada recorded 0 °C");
	expect(await post(sample)).toEqual([[OTHER, preview(null)]]);
	const prefix = "{user} measured ";
	const {next} = togglePlaceholder(prefix, "{degrees}", prefix.length, prefix.length);
	const draft = encodeOverride(next, true);
	await expect(save({[templateField]: "{count}"})).rejects.toThrow(/Include/);
	await save({[templateField]: draft});
	cluster = await cluster.restart();
	const restored = cluster.controller.config.get(templateField);
	expect(restored).toBe(draft);
	const exported = exportSettings(null, cluster.controller.config.toJSON());
	expect(parseSettings(null, {template_lab_reading: exported.template_lab_reading})).toEqual([
		{owner: null, field: templateField, value: draft},
	]);
	expect(preview(restored)).toBe("Lab | Ada measured 0");
	bot.send.mockClear();
	await cluster.call(new LayeredTestRequest(kind, 1, CHAT, OTHER, GUILD, next, false, true, layout));
	expect(bot.send).toHaveBeenCalledExactlyOnceWith(OTHER, `${preview(restored)} -test`);
	expect(await post(sample)).toEqual([[OTHER, preview(restored)]]);
	expect(await post()).toEqual([[OTHER, "Lab | old host"]]);
	await save({[bothField]: "true"});
	expect((await post({player: "Bob", degrees: -2})).sort()).toEqual([
		[CHAT, "Lab | Bob measured -2"], [OTHER, "Lab | Bob measured -2"],
	]);
	await save({[maintenanceField]: "false", [bothField]: "false"});
	expect(await post(sample)).toEqual([[CHAT, preview(restored)]]);
});

it("rejects duplicate ids and keys and disposes a handle in its own registry", () => {
	const {events, registry} = createCatalog();
	const event = events[kind];
	expect(() => registry.register(labReading)).toThrow(/Duplicate/);
	expect(() => registry.register({...labReading, id: "OTHER"})).toThrow(/Duplicate/);
	event.dispose();
	expect(registry.describe(kind)).toBeUndefined();
	expect(registry.list()).toHaveLength(13);
	expect(() => event.begin({...event.spec.example, mode: "delivery", seconds: 0})).toThrow(/Disposed/);
	expect(registry.register(labReading).descriptor.sample).toBe(descriptor(kind).sample);
});
