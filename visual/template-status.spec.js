import {test, expect} from "@playwright/test";
import {clearPicker, editEvent, openDashboard, openTemplates, pluginToggle, routeCheckbox} from "./helpers.js";

const entry = (page, name) => page.getByRole("complementary").getByRole("button", {name, exact: true});
const settings = page => page.getByRole("tab", {name: "Settings"}).click();
const writes = page => page.evaluate(() => [window.controllerWrites, window.instanceWrites]);

test("changing delivery preserves saved wording, unsaved edits and the active template", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const research = await editEvent(page, "Research Complete");
	await research.fill("Ready {technology_name}");
	await page.getByRole("button", {name: "Apply"}).click();
	await page.getByText("Confirm save").click();
	const saved = entry(page, "Research Complete");
	await expect(saved.getByText("Custom")).toBeVisible();
	for (const width of [1040, 760]) {
		await page.setViewportSize({width, height: 900});
		expect((await saved.boundingBox()).height).toBe((await entry(page, "Player chat").boundingBox()).height);
	}
	const before = await writes(page);
	const joins = await editEvent(page, "Player joins");
	await joins.fill("Welcome {user}");
	await settings(page);
	await routeCheckbox(page, "Player joins and leaves", "Regular").uncheck();
	await openTemplates(page);
	const current = entry(page, "Player joins");
	await expect(current).toHaveAttribute("aria-current", "true");
	await expect(current.getByTitle("Unsaved change")).toBeVisible();
	await expect(joins).toHaveValue("Welcome {user}");
	await expect(saved.getByText("Custom")).toBeVisible();
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(current.getByTitle("Unsaved change")).toHaveCount(0);
	await expect(await editEvent(page, "Research Complete")).toHaveValue("Ready {technology_name}");
	expect(await writes(page)).toEqual(before);
});

test("a plugin missing one maintenance destination warns on hover and focus until Revert", async ({page}) => {
	await openDashboard(page, "platform-arrival");
	const label = "Platform Transfer Complete";
	await pluginToggle(page, "surface export").click();
	await routeCheckbox(page, label, "Maintenance").check();
	await clearPicker(page, "Maintenance channel for Default");
	await page.getByRole("combobox", {name: "Maintenance channel for Dev One"}).press("ArrowDown");
	await page.locator(".ant-select-item-option").filter({hasText: "news"}).click();
	await expect(routeCheckbox(page, label, "Maintenance"))
		.toHaveAccessibleDescription(/No maintenance channel for Dev Two/);
	await openTemplates(page);
	await pluginToggle(page.getByRole("complementary"), "surface export").click();
	const item = entry(page, label);
	const warning = "Needs a channel · No maintenance channel for Dev Two";
	await expect(item).toHaveAccessibleDescription(warning);
	await item.hover();
	await expect(page.getByRole("tooltip")).toHaveText(warning);
	await page.mouse.move(0, 0);
	await expect(page.getByRole("tooltip")).toBeHidden();
	await item.focus();
	await expect(page.getByRole("tooltip")).toHaveText(warning);
	await item.press("Escape");
	await expect(page.getByRole("tooltip")).toBeHidden();
	await expect(item).toBeFocused();
	await item.press("Enter");
	await expect(item).toHaveAttribute("aria-current", "true");
	await expect(entry(page, "Host connections")).toHaveAccessibleDescription(/No maintenance channel for Default/);
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(item).toHaveAccessibleDescription("Off");
	await expect(entry(page, "Host connections")).toHaveAccessibleDescription(/^On/);
	expect(await writes(page)).toEqual([undefined, undefined]);
});

test("outbound chat, separate join and leave choices and detection each control their templates", async ({page}) => {
	await openDashboard(page, "mixed");
	await page.getByRole("button", {name: "Discord", exact: true}).click();
	await openTemplates(page);
	await expect(entry(page, "Shared layout")).toHaveAccessibleDescription("");
	await expect(entry(page, "Player chat")).toHaveAccessibleDescription("Off");
	await expect(entry(page, "Player joins")).toHaveAccessibleDescription("On · Maintenance");
	await expect(entry(page, "Player leaves")).toHaveAccessibleDescription("Off");
	const transfer = entry(page, "Player transfer");
	const reconnect = entry(page, "Player reconnect");
	await expect(transfer).toHaveAccessibleDescription("Off · Requires both joins and leaves");
	await expect(reconnect).toHaveAccessibleDescription("Off · Requires both joins and leaves");
	await settings(page);
	await routeCheckbox(page, "Player joins and leaves", "Maintenance").click();
	await openTemplates(page);
	await expect(transfer).toHaveAccessibleDescription(/^On/);
	await expect(reconnect).toHaveAccessibleDescription(/^On/);
	await settings(page);
	await page.getByRole("switch", {name: "Detect transfers and reconnects"}).click();
	await openTemplates(page);
	await expect(transfer).toHaveAccessibleDescription(/Off .* detection is off/);
	await expect(reconnect).toHaveAccessibleDescription(/Off .* detection is off/);
	await expect(entry(page, "Player leaves")).toHaveAccessibleDescription("On · Maintenance");
	expect(await writes(page)).toEqual([undefined, undefined]);
});

test("off instances are excluded from missing channels and host alerts keep the default", async ({page}) => {
	await openDashboard(page);
	await clearPicker(page, "Discord channel for Default");
	await openTemplates(page);
	const chat = entry(page, "Player chat");
	await expect(chat).toHaveAccessibleDescription("Needs a channel · No regular channel for Dev One");
	await expect(entry(page, "Autosaves")).toHaveAccessibleDescription("Off");
	for (const name of ["Dev One", "Dev Two"]) {
		await settings(page);
		await page.getByRole("combobox", {name: `Discord server for ${name}`}).press("ArrowDown");
		await page.locator(".ant-select-item-option:visible").filter({hasText: /^Off$/}).click();
		await openTemplates(page);
		const expected = name === "Dev One" ? "On · Regular" : "Off · All instances are off";
		await expect(chat).toHaveAccessibleDescription(expected);
	}
	await expect(entry(page, "Host connections")).toHaveAccessibleDescription("On · Maintenance");
	expect(await writes(page)).toEqual([undefined, undefined]);
});

test("compact chooser explains plugin defaults and names missing channels without hover", async ({page}) => {
	await page.setViewportSize({width: 320, height: 640});
	await openDashboard(page, "provider-defaults-single");
	await openTemplates(page);
	const compact = page.getByRole("combobox", {name: "Choose a template"});
	await expect(compact.getByRole("option", {name: "Joined · guard · On"})).toHaveCount(1);
	await expect(compact.getByRole("option", {name: "Griefing found · guard · Off"})).toHaveCount(1);
	await editEvent(page, "Griefing found");
	await expect(compact).toHaveAccessibleDescription("Off · Waiting for a separate maintenance channel");
	await settings(page);
	await page.getByText("Separate maintenance channel", {exact: true}).click();
	await clearPicker(page, "Maintenance channel for Default");
	await openTemplates(page);
	await expect(compact.getByRole("option", {name: "Griefing found · guard · Needs a channel"})).toHaveCount(1);
	await expect(compact).toHaveAccessibleDescription("Needs a channel · No maintenance channel for Dev One, Dev Two");
	await expect(page.locator(".cr-template-summary")).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
	expect(await writes(page)).toEqual([undefined, undefined]);
});

test("a direct link shares pending checks and distinguishes refused access from a missing channel", async ({page}) => {
	await openDashboard(page);
	await page.goto("/?outage=template-checks&tab=templates&event=CHAT");
	const chat = entry(page, "Player chat");
	await expect(chat).toHaveAccessibleDescription("Checking channels…");
	await expect(entry(page, "Host connections")).toHaveAccessibleDescription("On · Maintenance");
	await settings(page);
	await clearPicker(page, "Maintenance channel for Default");
	await openTemplates(page);
	const maintenance = entry(page, "Instance status");
	const missing = "Needs a channel · No maintenance channel for Dev One, Dev Two";
	await expect(maintenance).toHaveAccessibleDescription(missing);
	await page.evaluate(() => window.finishCheck());
	await expect(chat).toHaveAccessibleDescription("Check regular channel access");
	await expect(maintenance).toHaveAccessibleDescription(missing);
	await settings(page);
	await openTemplates(page);
	// One check per channel, even when the default is inherited and both tabs have mounted.
	expect(await page.evaluate(() => window.channelChecks)).toBe(3);
	expect(await writes(page)).toEqual([undefined, undefined]);
});

test("hidden instances and denied lookups do not claim that a channel is missing", async ({page}) => {
	await openDashboard(page, "hidden-instances");
	await openTemplates(page);
	await expect(entry(page, "Player chat")).toHaveAccessibleDescription(/Instance routes are hidden/);
	await expect(entry(page, "Host connections")).toHaveAccessibleDescription("On · Maintenance");
	await page.goto("/?outage=no-channel-check&tab=templates");
	await expect(entry(page, "Player joins")).toHaveAccessibleDescription(/Cannot verify Discord channels/);
	await expect(entry(page, "Autosaves")).toHaveAccessibleDescription("Off");
	expect(await page.evaluate(() => window.channelChecks)).toBeUndefined();
});

test("choosing a different server without a channel names the unfinished instance", async ({page}) => {
	await openDashboard(page);
	await page.getByRole("combobox", {name: "Discord server for Dev Two"}).press("ArrowDown");
	await page.locator(".ant-select-item-option").filter({hasText: "Lunar"}).click();
	await openTemplates(page);
	await expect(entry(page, "Player chat"))
		.toHaveAccessibleDescription("Needs a channel · No regular channel for Dev Two");
	await expect(entry(page, "Instance status")).toHaveAccessibleDescription(/Needs a channel .* Dev Two/);
	await settings(page);
	await page.getByRole("combobox", {name: "Discord channel for Dev Two"}).press("ArrowDown");
	await page.locator(".ant-select-item-option").filter({hasText: "lunar-chat"}).click();
	await openTemplates(page);
	await expect(entry(page, "Player chat")).toHaveAccessibleDescription("On · Regular");
	await expect(entry(page, "Instance status")).toHaveAccessibleDescription(/Maintenance channel skipped for Dev Two/);
	expect(await writes(page)).toEqual([undefined, undefined]);
});

test("transfers need a common channel across instances, reconnects on one instance", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const transfer = entry(page, "Player transfer");
	const reconnect = entry(page, "Player reconnect");
	// Both send regular notices, but Dev One uses #chat and Dev Two uses #outpost.
	await expect(transfer).toHaveAccessibleDescription(/Needs a shared channel/);
	await expect(reconnect).toHaveAccessibleDescription(/^On/);
	await settings(page);
	await page.getByRole("button", {name: "Reset Dev Two to default"}).click();
	await openTemplates(page);
	await expect(transfer).toHaveAccessibleDescription(/^On/);
	await expect(reconnect).toHaveAccessibleDescription(/^On/);
	expect(await writes(page)).toEqual([undefined, undefined]);
});
