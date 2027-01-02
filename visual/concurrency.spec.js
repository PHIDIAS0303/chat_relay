import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {test as base, expect} from "@playwright/test";
import {Role} from "@clusterio/lib";
import {loadTestPlugins, withController} from "../scripts/concurrency/controller.mjs";
import {rehearse} from "../scripts/concurrency/live.mjs";
import {withTwoTabs} from "../scripts/concurrency/tabs.mjs";
import {
	apply, button, chat, conflictNotice, input, maintenance, original, prefix, prefixConflict, review, saved,
	settingsAdapter, submit,
} from "../scripts/concurrency/settings.mjs";

const one = "111111111111111111";
const ops = "222222222222222222";
const two = "333333333333333333";
const seed = {
	settings: {"chat_relay.separate_maintenance_channel": true},
	instances: [
		{"instance.id": 1, "instance.name": "Dev One", [chat]: one, [maintenance]: ops},
		{"instance.id": 2, "instance.name": "Dev Two", [chat]: two},
	],
};
const first = "[Review-A]";
const second = "[Review-B]";
const test = base.extend({
	plugins: [async ({}, use) => {
		await use(await loadTestPlugins({chat_relay: process.cwd()}));
	}, {scope: "worker"}],
	cluster: async ({plugins}, use) => withController(plugins, seed, use),
});

const adapter = settingsAdapter(first, second, true);
const reset = (page, name) => button(page, `Reset ${name} to default`).click();
const current = ({controller}) => [
	controller.config.get(prefix),
	controller.instances.get(1).config.get(chat),
	controller.instances.get(1).config.get(maintenance),
	controller.instances.get(2).config.get(chat),
];

test("an instance editor can reset a route without channel lookup permission", async ({browser, cluster}) => {
	const {controller} = cluster;
	const role = new Role(101, "Instance editor", "", new Set([
		"core.control.connect", "core.instance.list", "core.instance.subscribe",
		"core.instance.get_config", "core.instance.update_config",
	]));
	controller.roles.set(role);
	const user = controller.users.getOrCreateUser("editor");
	user.roleIds.clear();
	user.roleIds.add(role.id);
	user.saveRecord();
	const target = {origin: cluster.origin, token: controller.users.signUserToken(user)};
	const lookups = [];
	await withTwoTabs(browser, target, {
		...adapter,
		async ready(page) {
			await expect(button(page, "Reset Dev Two to default")).toBeVisible();
		},
		classify(frame) {
			if (/^chat_relay:(BotStatus|CheckChannel|CheckInvite|ListServers|ListChannels)Request$/.test(frame.name)) {
				lookups.push(frame.name);
			}
			return adapter.classify(frame);
		},
	}, async (a, b) => {
		await expect(input(a.page)).toHaveCount(0);
		await reset(a.page, "Dev Two");
		await review(a.page);
		expect(current(cluster)).toEqual([original, one, ops, two]);
		await saved(a.page);
		expect(a.writes).toEqual([{label: `2:${chat}`, result: "response"}]);
		expect(b.writes).toEqual([]);
		expect(current(cluster)).toEqual([original, one, ops, null]);
		expect(lookups).toEqual([]);
	});
});

for (const late of [false, true]) {
	const when = late ? "after the last read" : "before confirmation";
	test(`a concurrent prefix save ${when} preserves the draft and refreshes the next review`,
		async ({browser, cluster}) => {
			const read = () => cluster.controller.config.get(prefix);
			const accepted = {label: "prefix", result: "response"};
			// The dashboard notices an early conflict itself. Only the controller can refuse a late one.
			const refused = late ? [{label: "prefix", result: "responseError"}] : [];
			expect(await prefixConflict(browser, cluster, {late, first, second, read})).toEqual({
				drafted: {
					a: [JSON.stringify(original), JSON.stringify(first)],
					b: [JSON.stringify(original), JSON.stringify(second)], stored: original,
				},
				competing: {stored: first},
				refused: {draft: second, writes: {a: [accepted], b: refused}, stored: first},
				reviewed: {
					b: [JSON.stringify(first), JSON.stringify(second)], writes: {a: [accepted], b: refused},
				},
				confirmed: {writes: {a: [accepted], b: [...refused, accepted]}, stored: second},
			});
		});
}

test("the conflict notice leaves the next review and Revert clickable", async ({browser, cluster}) => {
	await withTwoTabs(browser, cluster, adapter, async (a, b) => {
		await input(a.page).fill(first);
		await input(b.page).fill(second);
		await review(a.page);
		await review(b.page);
		await saved(a.page);
		await submit(b.page);
		await expect(conflictNotice(b.page, "In-game prefix")).toBeVisible();
		await expect(b.page.getByRole("dialog")).toBeHidden();
		for (const width of [1000, 390]) {
			await b.page.setViewportSize({width, height: 720});
			await apply(b.page).click({trial: true, timeout: 2000});
			await button(b.page, "Revert").click({trial: true, timeout: 2000});
		}
		const next = await review(b.page);
		await expect(next.getByRole("cell")).toHaveText([JSON.stringify(first), JSON.stringify(second)]);
		await button(next, "Back to editing").press("Escape");
		await expect(next).toBeHidden();
		await expect(input(b.page)).toHaveValue(second);
		await button(b.page, "Revert").click();
		await expect(input(b.page)).toHaveValue(first);
		expect(b.writes).toEqual([]);
	});
});

test("after a partial save, retry writes only the one remaining field", async ({browser, cluster}) => {
	await withTwoTabs(browser, cluster, adapter, async (a, b) => {
		// A clears just maintenance on the first instance. B clears both channels there.
		await a.page.getByRole("combobox", {name: "Maintenance channel for Dev One"}).press("Delete");
		await reset(a.page, "Dev Two");
		await input(b.page).fill(second);
		await reset(b.page, "Dev One");
		await reset(b.page, "Dev Two");
		await review(a.page);
		await review(b.page);
		expect(current(cluster)).toEqual([original, one, ops, two]);

		const both = `1:${chat},${maintenance}`;
		await b.interleave(both, () => submit(b.page), async () => {
			expect(current(cluster)).toEqual([second, one, ops, two]);
			await saved(a.page);
			expect(current(cluster)).toEqual([second, one, null, null]);
		});
		await expect(conflictNotice(b.page, "Dev One · Maintenance channel")).toBeVisible();
		await expect(b.page.getByRole("dialog")).toBeHidden();
		const partial = [{label: "prefix", result: "response"}, {label: both, result: "responseError"}];
		expect(b.writes).toEqual(partial);
		expect(current(cluster)).toEqual([second, one, null, null]);
		const retry = await review(b.page);
		await expect(retry.getByRole("row", {name: /Dev One Chat channel/})).toBeVisible();
		await expect(retry.getByRole("cell")).toHaveText([one, "Inherit"]);
		await saved(b.page);
		expect(b.writes).toEqual([...partial, {label: `1:${chat}`, result: "response"}]);
		expect(current(cluster)).toEqual([second, null, null, null]);
	});
});

test("the operator check restores its prefix on the disposable controller", async ({cluster}) => {
	const {ControllerSettingsSaveRequest} = await import("../dist/node/lib/settingsMessages.js");
	const receipt = await rehearse("--live", cluster, ControllerSettingsSaveRequest);
	expect(receipt).toBeTruthy();
	expect(current(cluster)).toEqual([original, one, ops, two]);
	const config = JSON.parse(await readFile(cluster.controller.config.filepath, "utf8"));
	expect(config[prefix]).toBe(original);
});

test("an edit between the final read and cleanup survives both cleanup and recovery", async ({cluster}) => {
	const {ControllerSettingsSaveRequest} = await import("../dist/node/lib/settingsMessages.js");
	// Simulate a third administrator just as the operator constructs its guarded restore request.
	function InterruptedRestore(fields, expected) {
		cluster.controller.config.set(prefix, "[Other]");
		return new ControllerSettingsSaveRequest(fields, expected);
	}
	await expect(rehearse("--live", cluster, InterruptedRestore)).rejects.toThrow(/Changed since your review/);
	await expect(rehearse("--recover", cluster, ControllerSettingsSaveRequest)).rejects.toThrow(/Another prefix/);
	expect(current(cluster)).toEqual(["[Other]", one, ops, two]);
});

test("when A clears the same override, B has no retry", async ({browser, cluster}) => {
	await withTwoTabs(browser, cluster, adapter, async (a, b) => {
		for (const {page} of [a, b]) {
			await reset(page, "Dev Two");
			await review(page);
		}
		await b.interleave(`2:${chat}`, () => submit(b.page), () => saved(a.page));
		await expect(conflictNotice(b.page, "Dev Two · Chat channel")).toBeVisible();
		await expect(b.page.getByRole("dialog")).toBeHidden();
		await expect(apply(b.page)).toHaveCount(0);
		expect(b.writes).toEqual([{label: `2:${chat}`, result: "responseError"}]);
		expect(current(cluster)).toEqual([original, one, ops, null]);
	});
});

test("edits to unrelated settings both reach disk without a retry", async ({browser, cluster}) => {
	await withTwoTabs(browser, cluster, adapter, async (a, b) => {
		await reset(a.page, "Dev Two");
		await input(b.page).fill(second);
		await review(a.page);
		await review(b.page);
		await b.interleave("prefix", () => submit(b.page), () => saved(a.page));
		await expect(apply(b.page)).toHaveCount(0);
		expect(b.writes).toEqual([{label: "prefix", result: "response"}]);
		expect(current(cluster)).toEqual([second, one, ops, null]);
	});
	const {controller} = cluster;
	await controller.saveData();
	const instances = join(controller.config.get("controller.database_directory"), "instances.json");
	const rows = JSON.parse(await readFile(instances, "utf8"));
	expect(rows.find(row => row.config["instance.id"] === 2).config[chat]).toBeNull();
	expect(JSON.parse(await readFile(controller.config.filepath, "utf8"))[prefix]).toBe(second);
});

test("back to editing and revert never submit the abandoned draft", async ({browser, cluster}) => {
	await withTwoTabs(browser, cluster, adapter, async (a, b) => {
		await input(b.page).fill(second);
		await reset(b.page, "Dev Two");
		await review(b.page);
		await button(b.page, "Back to editing").click();
		await expect(input(b.page)).toHaveValue(second);
		await button(b.page, "Revert").click();
		await expect(input(b.page)).toHaveValue(original);
		await expect(apply(b.page)).toHaveCount(0);
		await expect(input(a.page)).toHaveValue(original);
		expect(b.writes).toEqual([]);
		expect(current(cluster)).toEqual([original, one, ops, two]);
	});
});
