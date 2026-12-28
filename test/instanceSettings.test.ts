import {Address, MessageRequest, ValidationError} from "@clusterio/lib";
import {expect, test as base} from "vitest";
import {NOTICES, plugin} from "../index.js";
import {
	DEFAULT_CHANNEL, INSTANCE_CHANNEL, INSTANCE_MAINTENANCE, keyOf, valuesOf,
} from "../lib/settings.js";
import {controllerSettingsRequest, instanceSettingsRequest} from "../lib/settingsSave.js";
import {ControllerSettingsSaveRequest, InstanceSettingsSaveRequest} from "../lib/settingsMessages.js";
import {fromControl, operator, startController} from "./controller.js";
import {checkedUser} from "./fakes.js";

const channel = "100000000000000010";
const other = "100000000000000020";
const test = base.extend("cluster", async ({}, {onCleanup}) => {
	const cluster = await startController({instances: [{id: 1, settings: {[INSTANCE_CHANNEL]: channel}}]});
	onCleanup(cluster.stop);
	const config = cluster.records[0].config;
	const read = () => {
		const saved = new Map([
			...valuesOf(null, cluster.controller.config.toRemote("control")),
			...valuesOf(1, config.toRemote("control")),
		]);
		return (owner: number | null, field: string) => saved.get(keyOf(owner, field)) ?? null;
	};
	return {...cluster, read, config};
});

test.for([INSTANCE_CHANNEL, INSTANCE_MAINTENANCE] as const)("a late change of %s refuses the entire row", async (
	field, {cluster: {call, read, controller, config}},
) => {
	const fields = {[INSTANCE_CHANNEL]: "", [INSTANCE_MAINTENANCE]: channel};
	const stale = instanceSettingsRequest(1, fields, read());
	config.set(field, other);
	const before = config.toRemote("control");
	await expect(call(stale)).rejects.toThrow(/Changed since your review: Instance 1 · .* channel/);
	expect(config.toRemote("control")).toEqual(before);
	expect(controller.instances.overrideField).not.toHaveBeenCalled();
	expect(controller.instanceConfigUpdated).not.toHaveBeenCalled();

	await expect(call(instanceSettingsRequest(1, fields, read()))).resolves.toEqual({
		[INSTANCE_CHANNEL]: null, [INSTANCE_MAINTENANCE]: channel,
	});
	expect(controller.instances.checkInheritance).toHaveBeenCalledOnce();
	expect(controller.instances.overrideField.mock.calls.map(([, name]) => name)).toEqual(Object.keys(fields));
	expect(controller.instanceConfigUpdated).toHaveBeenCalledOnce();
});

test("a simultaneous change to another channel is preserved", async ({cluster: {call, read, config}}) => {
	const save = instanceSettingsRequest(1, {[INSTANCE_CHANNEL]: "off"}, read());
	config.set(INSTANCE_MAINTENANCE, other);
	await expect(call(save)).resolves.toEqual({[INSTANCE_CHANNEL]: "off"});
	expect(config.get(INSTANCE_MAINTENANCE)).toBe(other);
});

test("a missing comparison or a non-channel field cannot change a config", async ({cluster: {config, call}}) => {
	const before = config.toRemote("control");
	await expect(call(new InstanceSettingsSaveRequest(1, {[INSTANCE_CHANNEL]: other}, {})))
		.rejects.toBeInstanceOf(ValidationError);
	await expect(call(new InstanceSettingsSaveRequest(1, {"instance.name": "Edited"}, {"instance.name": "Instance 1"})))
		.rejects.toBeInstanceOf(ValidationError);
	expect(config.toRemote("control")).toEqual(before);
});

test("a routed notification checks its actual destinations again at commit", async ({cluster}) => {
	const field = NOTICES.AUTOSAVE.field;
	const save = () => controllerSettingsRequest({[field]: "true"}, cluster.read(), [
		{owner: 1, field: INSTANCE_CHANNEL}, {owner: null, field: DEFAULT_CHANNEL},
	])!;
	const original = save();
	cluster.config.set(INSTANCE_CHANNEL, other);
	await expect(cluster.call(original)).rejects.toThrow("Instance 1 · Chat channel");
	const second = save();
	cluster.controller.config.set(DEFAULT_CHANNEL, other);
	await expect(cluster.call(second)).rejects.toThrow("Default · Chat channel");
	expect(cluster.controller.config.get(field)).toBe(false);
});

test("per-instance changes require both instance permissions, route checks require only instance read", () => {
	expect(plugin.messages).toContain(InstanceSettingsSaveRequest);
	const read = "core.instance.get_config";
	const write = "core.instance.update_config";
	const user = (...permissions: string[]) => checkedUser(operator("editor", permissions));
	for (const permission of [read, write]) {
		expect(() => InstanceSettingsSaveRequest.permission(user(permission))).toThrow();
	}
	InstanceSettingsSaveRequest.permission(user(read, write));
	const config = ["core.controller.get_config", "core.controller.update_config"];
	const message = new MessageRequest(1, fromControl(), new Address(Address.controller, 0), "save", {routes: []});
	ControllerSettingsSaveRequest.permission(user(...config));
	expect(() => ControllerSettingsSaveRequest.permission(user(...config), message)).toThrow(read);
	ControllerSettingsSaveRequest.permission(user(...config, read), message);
});
