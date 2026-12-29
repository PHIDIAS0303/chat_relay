import {test, expect} from "@playwright/test";
import {routingTable, openDashboard, clearPicker, routeCheckbox, pluginToggle} from "./helpers.js";

test("switching modes keeps saved maintenance choices and leaves empty rows unassigned", async ({page}) => {
	await openDashboard(page, "move");
	const table = routingTable(page);
	await clearPicker(page, "Maintenance channel for Default");
	await page.getByText("Single channel", {exact: true}).click();
	await page.getByText("Separate maintenance channel", {exact: true}).click();
	await expect(table.getByText("Select channel", {exact: true})).toHaveCount(2);
	await expect(table.getByRole("row", {name: /Dev One/})).toContainText("#operations");
	await expect(page.getByTitle("1 change", {exact: true})).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites || window.instanceWrites)).toBeUndefined();
});

test("returning to separate channels explains a saved override matching regular chat", async ({page}) => {
	await openDashboard(page, "move");
	const table = routingTable(page);
	const row = table.getByRole("row", {name: /Dev One/});
	await clearPicker(page, "Maintenance channel for Default");
	await page.getByText("Single channel", {exact: true}).click();
	await page.getByRole("combobox", {name: "Discord channel for Default"}).press("ArrowDown");
	await page.locator(".ant-select-dropdown").getByText("#operations", {exact: true}).click();
	await page.getByText("Separate maintenance channel", {exact: true}).click();
	await expect(row.getByText("Same as regular", {exact: true})).toBeVisible();
	await expect(row.getByRole("button", {name: /maintenance alerts are skipped/i})).toBeVisible();
	await expect(table.getByText("Select channel", {exact: true})).toHaveCount(2);
	const picker = row.getByRole("combobox", {name: "Maintenance channel for Dev One"});
	await picker.fill("chat");
	await picker.press("Delete");
	await picker.press("Escape");
	await expect(row).toContainText("Same as regular");
	await picker.press("Delete");
	await expect(table.getByText("Select channel", {exact: true})).toHaveCount(3);
	await expect(row).toContainText("#operations");
	await expect(row.getByRole("button", {name: /skipped/})).toHaveCount(0);
	await page.getByRole("button", {name: "Revert", exact: true}).click();
	await expect(table.getByText("#operations", {exact: true})).toHaveCount(3);
	expect(await page.evaluate(() => window.controllerWrites || window.instanceWrites)).toBeUndefined();
});

test("a matching inherited maintenance channel can be replaced without clearing the default", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	await openDashboard(page, "operations");
	const row = routingTable(page).getByRole("row", {name: /Dev Two/});
	await page.getByRole("combobox", {name: "Discord channel for Dev Two"}).press("ArrowDown");
	await page.locator(".ant-select-dropdown").getByText("#operations", {exact: true}).click();
	const label = row.getByText("Same as regular", {exact: true});
	await expect(label).toBeVisible();
	const fits = await label.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight);
	expect(fits).toBe(true);
	const picker = row.getByRole("combobox", {name: "Maintenance channel for Dev Two"});
	await picker.press("Delete");
	await expect(row.getByRole("button", {name: /inherited maintenance channel/i})).toBeVisible();
	const denied = row.getByRole("button", {name: /Maintenance channel for Dev Two.*Missing View Channel/});
	await page.clock.fastForward(61_000);
	await expect(denied).toBeVisible();
	await expect(label).toBeVisible();
	await page.clock.fastForward(61_000);
	await expect(denied).toHaveCount(0);
	await expect(row.getByRole("button", {name: /inherited maintenance channel/i})).toBeVisible();
	await expect(label).toBeVisible();
	await picker.press("ArrowDown");
	const list = page.locator(".ant-select-dropdown:visible");
	await expect(list.getByText("#operations", {exact: true})).toHaveCount(0);
	await list.getByText("#chat", {exact: true}).click();
	await expect(row).not.toContainText("Same as regular");
	await page.getByRole("button", {name: "Apply"}).click();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.instanceWrites)).toEqual({
		"chat_relay.channel_id": "100000000000000003", "chat_relay.maintenance_channel_id": "100000000000000002",
	});
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("clearing a focused channel with Delete does not interrupt a search", async ({page}) => {
	await openDashboard(page);
	const picker = page.getByRole("combobox", {name: "Discord channel for Default"});
	await picker.fill("chat");
	await picker.press("Delete");
	await expect(page.locator(".change-review")).toHaveCount(0);
	await picker.press("Escape");
	await picker.press("Delete");
	await expect(page.getByRole("row", {name: /Default Clear/})).not.toContainText("#chat");
	await expect(page.getByRole("row", {name: /Default Clear/})).toContainText("#operations");
});

test("all routing fields use the server picker’s inline clear affordance only on their own values", async ({page}) => {
	await openDashboard(page);
	const row = page.getByRole("row", {name: /Default Clear/});
	await expect(row.locator(".ant-select .ant-select-clear")).toHaveCount(3);
	await expect(page.getByRole("row", {name: /Dev One/}).locator(".ant-select-clear")).toHaveCount(0);
	await expect(row.locator(".cr-channel-control > button")).toHaveCount(0);
});

test("clearing an inaccessible regular channel keeps the verified maintenance server", async ({page}) => {
	await openDashboard(page, "missing-regular");
	await clearPicker(page, "Discord channel for Default");
	await expect(page.getByRole("row", {name: /Default Clear/})).toContainText("#operations");
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog")).toContainText("Solar");
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.default_channel_id": "", "chat_relay.default_server_id": "100000000000000001",
	});
});

test("choosing a recovery server preserves maintenance when both channel lookups fail", async ({page}) => {
	await openDashboard(page, "missing-both");
	const row = routingTable(page).getByRole("row", {name: /Default Clear/});
	await expect(row.getByText("Unavailable channel", {exact: true})).toHaveCount(2);
	await clearPicker(page, "Discord channel for Default");
	await expect(page.getByRole("button", {name: "Apply"})).toBeDisabled();
	await expect(page.getByText(/Select a default server to keep maintenance/)).toBeVisible();
	await page.getByRole("combobox", {name: "Discord server for Default"}).press("ArrowDown");
	await page.locator(".ant-select-dropdown").getByText("Solar", {exact: true}).click();
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog")).toContainText("Solar");
	await expect(page.getByRole("dialog")).not.toContainText("Maintenance channel");
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.default_channel_id": "", "chat_relay.default_server_id": "100000000000000001",
	});
});

test("clear only regular, keep server and maintenance, then save directions independently", async ({page}) => {
	await openDashboard(page);
	const row = page.getByRole("row", {name: /Default Clear/});
	await clearPicker(page, "Discord channel for Default");
	await expect(row).toContainText("Solar");
	await expect(row).toContainText("#operations");
	await page.getByRole("button", {name: "Discord", exact: true}).click();
	await expect(page.getByRole("button", {name: "Discord", exact: true})).toHaveAttribute("aria-pressed", "true");
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog")).toContainText("Default Discord server");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.default_channel_id": "", "chat_relay.default_server_id": "100000000000000001",
		"chat_relay.factorio_to_discord": "false",
	});
	await expect(row).toContainText("#operations");
});

test("choose a Discord thread and route both kinds of notification to both destinations", async ({page}) => {
	await openDashboard(page, "provider");
	await pluginToggle(page, "surface export").click();
	await page.getByRole("combobox", {name: "Discord channel for Default"}).press("ArrowDown");
	await page.getByText("Build notes", {exact: true}).click();
	await routeCheckbox(page, "Research Complete", "Maintenance").check();
	await routeCheckbox(page, "Surface export finished", "Regular").check();
	await routeCheckbox(page, "Surface export finished", "Maintenance").check();
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog")).toContainText("Both");
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toMatchObject({
		"chat_relay.default_channel_id": "100000000000000009",
		"chat_relay.maintenance_research_finished": "true", "chat_relay.both_research_finished": "true",
		"chat_relay.plugin_notifications": {"surface_export.export_finished": {
			enabled: true, maintenance: true, both: true,
		}},
	});
});

test("maintenance-only routing rechecks permissions without a regular channel", async ({page}) => {
	await openDashboard(page, "operations");
	await clearPicker(page, "Discord channel for Default");
	await clearPicker(page, "Discord channel for Dev Two");
	const warnings = page.getByRole("button", {name: /Missing View Channel/});
	await page.clock.fastForward(61_000);
	await expect(warnings).toHaveCount(3);
	await page.clock.fastForward(61_000);
	await expect(warnings).toHaveCount(0);
});

test("default server can be saved on its own and cancel does not write", async ({page}) => {
	await openDashboard(page);
	await clearPicker(page, "Discord channel for Default");
	await clearPicker(page, "Maintenance channel for Default");
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog")).toContainText("Solar");
	await page.getByText("Back to editing").click();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByRole("button", {name: "Apply"}).click();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.default_channel_id": "", "chat_relay.default_server_id": "100000000000000001",
		"chat_relay.default_maintenance_channel_id": "",
	});
});

test("choose a new default server and maintenance thread with no regular channel", async ({page}) => {
	await openDashboard(page);
	await page.getByRole("button", {name: "Clear default channel"}).click();
	const server = page.getByRole("combobox", {name: "Discord server for Default"});
	await server.press("ArrowDown");
	await page.locator(".ant-select-dropdown").getByText("Solar", {exact: true}).click();
	// Flush rc-select's deferred focus return before moving to the next picker.
	await page.clock.runFor(1);
	await page.getByRole("combobox", {name: "Maintenance channel for Default"}).press("ArrowDown");
	await page.getByText("Build notes", {exact: true}).click();
	await page.getByRole("button", {name: "Apply"}).click();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.default_channel_id": "", "chat_relay.default_server_id": "100000000000000001",
		"chat_relay.default_maintenance_channel_id": "100000000000000009",
	});
});

for (const [name, affected] of [["outpost", 1], ["operations", 3], ["chat", 2]]) {
	test(`${name} loses access and recovers without a reload`, async ({page}) => {
		await openDashboard(page, name);
		const routing = page.getByRole("table", {name: "Channel routing"});
		const warnings = routing.getByRole("button", {name: /Missing View Channel/});
		const height = (await routing.boundingBox()).height;
		await expect(warnings).toHaveCount(0);
		await page.clock.fastForward(61_000);
		await expect(warnings).toHaveCount(affected);
		await expect(routing.getByRole("cell").filter({has: page.getByRole("button", {name: /Missing View Channel/}),
			hasText: `#${name}`})).toHaveCount(affected);
		expect((await routing.boundingBox()).height).toBe(height);
		await page.clock.fastForward(61_000);
		await expect(warnings).toHaveCount(0);
		await expect(page.locator(".change-review")).toHaveCount(0);
	});
}

test("manual refresh rechecks channels without losing edits", async ({page}) => {
	await openDashboard(page, "outpost");
	await routeCheckbox(page, "Autosaves", "Maintenance").click();
	const refresh = async () => {
		await page.getByText("Manage bot").click();
		await page.getByRole("menuitem", {name: "Refresh"}).click();
	};
	const warning = page.getByRole("button", {name: /Missing View Channel/});
	await refresh();
	await expect(warning).toHaveCount(1);
	await refresh();
	await expect(routingTable(page).getByText("#outpost", {exact: true})).toBeVisible();
	await expect(warning).toHaveCount(0);
	await expect(page.getByTitle("1 change", {exact: true})).toBeVisible();
});

test("channel icons distinguish voice, announcements and stages and survive inheritance", async ({page}) => {
	await openDashboard(page);
	const chat = page.getByRole("combobox", {name: "Discord channel for Default"});
	await chat.press("ArrowDown");
	const menu = page.locator(".ant-select-dropdown");
	await expect(menu.getByText("#chat", {exact: true})).toBeVisible();
	for (const [name, type] of [["lounge", "Voice"], ["news", "Announcement"], ["events", "Stage"]]) {
		await expect(menu.getByText(name, {exact: true}).getByRole("img", {name: `${type} channel`})).toBeVisible();
	}
	await chat.fill("lou");
	await menu.getByText("lounge", {exact: true}).click();
	const routing = page.getByRole("table", {name: "Channel routing"});
	await expect(routing.getByRole("img", {name: "Voice channel"})).toHaveCount(2);
});

test("failed server and channel lists recover without a reload", async ({page}) => {
	await openDashboard(page, "lists");
	const server = page.getByRole("combobox", {name: "Discord server for Default"});
	const chat = page.getByRole("combobox", {name: "Discord channel for Default"});
	await expect(server).toBeDisabled();
	await expect(chat).toBeDisabled();
	await page.clock.fastForward(61_000);
	await expect(server).toBeEnabled();
	await expect(chat).toBeEnabled();
	await chat.press("ArrowDown");
	await expect(page.locator(".ant-select-dropdown").getByText("#outpost", {exact: true})).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.locator(".change-review")).toHaveCount(0);
});

test("pasting another server’s channel exposes stale overrides and allows independent reset", async ({page}) => {
	await openDashboard(page, "move");
	const server = page.getByRole("combobox", {name: "Discord server for Default"});
	await server.press("ArrowDown");
	await server.fill("200000000000000002");
	await page.getByText("#lunar-chat", {exact: true}).click();
	const row = page.getByRole("row", {name: /Dev One/});
	await expect(row).toContainText("#lunar-chat");
	await expect(row.getByRole("button", {name: /#operations belongs to Solar/})).toBeVisible();
	await expect(page.getByTitle("2 changes", {exact: true})).toBeVisible();
	await page.getByRole("combobox", {name: "Maintenance channel for Default"}).press("ArrowDown");
	await page.getByText("#lunar-ops", {exact: true}).click();
	await clearPicker(page, "Maintenance channel for Dev One");
	await expect(row).toContainText("#lunar-ops");
	await expect(row).toContainText("#lunar-chat");
	await expect(row.getByRole("button", {name: /override/})).toHaveCount(0);
	await page.getByRole("button", {name: "Apply"}).click();
	const review = page.getByRole("dialog", {name: "Review 3 changes"});
	await expect(review.getByRole("row", {name: "Dev One Maintenance channel Solar / #operations Inherit"}))
		.toBeVisible();
	await expect(review.getByRole("row", {name: /Dev One Chat channel/})).toHaveCount(0);
});
