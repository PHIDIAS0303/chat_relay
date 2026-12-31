import {test, expect} from "@playwright/test";
import {clearPicker, editEvent, openDashboard, openTemplates, pluginToggle, routeCheckbox} from "./helpers.js";

const entry = (page, name) => page.getByRole("complementary").getByRole("button", {name, exact: true});
const settings = page => page.getByRole("tab", {name: "Settings"}).click();
const writes = page => page.evaluate(() => [window.controllerWrites, window.instanceWrites]);

// A whole-page screenshot can miss a 13px icon. Check the shape and the paint the reader sees.
async function expectIcon(row, state) {
	const badge = row.locator(".cr-template-status");
	await expect(badge).toBeVisible();
	await expect(badge).toHaveAttribute("data-status", state);
	await expect(badge).toHaveAttribute("aria-hidden", "true");
	const svg = badge.locator("svg");
	if (state === "off") {
		await expect(svg).toHaveCount(0);
		const ring = await badge.evaluate(element => {
			const style = getComputedStyle(element, "::before");
			return {
				hollow: style.backgroundColor === "rgba(0, 0, 0, 0)",
				round: parseFloat(style.width) > 0 && style.width === style.height && style.borderRadius === "50%",
				outline: style.borderStyle === "solid" && parseFloat(style.borderWidth) > 0,
				color: style.borderTopColor,
			};
		});
		expect(ring).toEqual({hollow: true, round: true, outline: true, color: "rgb(155, 169, 185)"});
		return;
	}
	const [icon, fill] = {
		on: ["check-circle", "rgb(101, 217, 157)"],
		warning: ["warning", "rgb(255, 196, 91)"],
		checking: ["loading", "rgb(155, 169, 185)"],
	}[state];
	await expect(svg).toBeVisible();
	await expect(svg).toHaveAttribute("data-icon", icon);
	await expect(svg).toHaveCSS("fill", fill);
}

async function saveResearch(page) {
	await openDashboard(page);
	await openTemplates(page);
	const research = await editEvent(page, "Research Complete");
	await research.fill("Ready {technology_name}");
	await page.getByRole("button", {name: "Apply"}).click();
	await page.getByText("Confirm save").click();
	await expect(entry(page, "Research Complete").getByText("Custom")).toBeVisible();
}

test("a Custom badge leaves the status row at the same height as Player chat", async ({page}) => {
	await saveResearch(page);
	const saved = entry(page, "Research Complete");
	for (const width of [1040, 760]) {
		await page.setViewportSize({width, height: 900});
		expect((await saved.boundingBox()).height).toBe((await entry(page, "Player chat").boundingBox()).height);
	}
});

test("changing delivery and reverting leaves saved wording and its Custom badge intact", async ({page}) => {
	await saveResearch(page);
	const before = await writes(page);
	await settings(page);
	await routeCheckbox(page, "Research Complete", "Regular").uncheck();
	await openTemplates(page);
	const saved = entry(page, "Research Complete");
	await expect(saved).toHaveAccessibleDescription("Off · Custom");
	await expect(saved.getByText("Custom")).toBeVisible();
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(saved).toHaveAccessibleDescription("On · Regular · Custom");
	await expect(await editEvent(page, "Research Complete")).toHaveValue("Ready {technology_name}");
	expect(await writes(page)).toEqual(before);
});

test("turning joins off keeps the active draft until Revert restores the regular route", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const joins = await editEvent(page, "Player joins");
	const current = entry(page, "Player joins");
	await expect(current).toHaveAccessibleDescription("On · Regular");
	await expectIcon(current, "on");
	await joins.fill("Welcome {user}");
	await settings(page);
	await routeCheckbox(page, "Player joins and leaves", "Regular").uncheck();
	await openTemplates(page);
	await expect(current).toHaveAccessibleDescription("Off · Unsaved change");
	await expectIcon(current, "off");
	await expect(current).toHaveAttribute("aria-current", "true");
	await expect(current.getByTitle("Unsaved change")).toBeVisible();
	await expect(joins).toHaveValue("Welcome {user}");
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(current.getByTitle("Unsaved change")).toHaveCount(0);
	await expect(current).toHaveAccessibleDescription("On · Regular");
	await expectIcon(current, "on");
	expect(await writes(page)).toEqual([undefined, undefined]);
});

const platform = "Platform Transfer Complete";
const missingDevTwo = "Needs a channel · No maintenance channel for Dev Two";

async function missingPluginDestination(page) {
	await openDashboard(page, "platform-arrival");
	await pluginToggle(page, "surface export").click();
	await routeCheckbox(page, platform, "Maintenance").check();
	await clearPicker(page, "Maintenance channel for Default");
	await page.getByRole("combobox", {name: "Maintenance channel for Dev One"}).press("ArrowDown");
	await page.locator(".ant-select-item-option").filter({hasText: "news"}).click();
	await expect(routeCheckbox(page, platform, "Maintenance"))
		.toHaveAccessibleDescription(/No maintenance channel for Dev Two/);
	await openTemplates(page);
	await pluginToggle(page.getByRole("complementary"), "surface export").click();
	return entry(page, platform);
}

test("hovering a plugin warning names just the instance missing its destination", async ({page}) => {
	const item = await missingPluginDestination(page);
	await expect(item).toHaveAccessibleDescription(missingDevTwo);
	await expectIcon(item, "warning");
	await item.hover();
	await expect(page.getByRole("tooltip")).toHaveText(missingDevTwo);
	await page.mouse.move(0, 0);
	await expect(page.getByRole("tooltip")).toBeHidden();
});

test("Escape hides a focused warning without losing keyboard selection", async ({page}) => {
	const item = await missingPluginDestination(page);
	await item.focus();
	await expect(page.getByRole("tooltip")).toHaveText(missingDevTwo);
	await item.press("Escape");
	await expect(page.getByRole("tooltip")).toBeHidden();
	await expect(item).toBeFocused();
	await item.press("Enter");
	await expect(item).toHaveAttribute("aria-current", "true");
});

test("Revert restores the plugin and host routes without a write", async ({page}) => {
	const item = await missingPluginDestination(page);
	await item.click();
	await expect(item).toHaveAccessibleDescription(missingDevTwo);
	const host = entry(page, "Host connections");
	await expect(host).toHaveAccessibleDescription("Needs a channel · No maintenance channel for Default");
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(item).toHaveAccessibleDescription("Off");
	await expectIcon(item, "off");
	await expect(host).toHaveAccessibleDescription("On · Maintenance");
	expect(await writes(page)).toEqual([undefined, undefined]);
});

test("a failed plugin refresh replaces stale delivery advice until details return", async ({page}) => {
	await openDashboard(page, "provider-defaults");
	await openTemplates(page);
	await editEvent(page, "Griefing found", "guard");
	const item = entry(page, "Griefing found");
	await expect(item).toHaveAccessibleDescription("On · Maintenance");
	const refresh = offline => page.evaluate(value => {
		window.pluginEventsOffline = value;
		window.dispatchEvent(new Event("focus"));
	}, offline);
	await refresh(true);
	await expect(item).toHaveAccessibleDescription("Plugin details unavailable");
	await expectIcon(item, "warning");
	await expect(entry(page, "Player chat")).toHaveAccessibleDescription("On · Regular");
	await refresh(false);
	await expect(item).toHaveAccessibleDescription("On · Maintenance");
	await expectIcon(item, "on");
});

test("Shared layout has no delivery status of its own", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const layout = entry(page, "Shared layout");
	await expect(layout).toHaveAccessibleDescription("");
	await expect(layout.locator(".cr-template-status")).toHaveCount(0);
});

test("turning off outbound chat turns off Player chat", async ({page}) => {
	await openDashboard(page);
	await page.getByRole("button", {name: "Discord", exact: true}).click();
	await openTemplates(page);
	const chat = entry(page, "Player chat");
	await expect(chat).toHaveAccessibleDescription("Off");
	await expectIcon(chat, "off");
});

test("an event sent to both channels names Regular and Maintenance", async ({page}) => {
	await openDashboard(page);
	await routeCheckbox(page, "Research Complete", "Maintenance").check();
	await openTemplates(page);
	const research = entry(page, "Research Complete");
	await expect(research).toHaveAccessibleDescription("On · Regular and Maintenance");
	await expectIcon(research, "on");
	expect(await writes(page)).toEqual([undefined, undefined]);
});

const pairedOn = "On · Only in channels that receive both joins and leaves";

for (const name of ["Player transfer", "Player reconnect"]) {
	test(`${name} stays on through Regular when Player leaves lacks a maintenance channel`, async ({page}) => {
		await openDashboard(page, "leave-both");
		await page.getByRole("button", {name: "Reset Dev Two to default"}).click();
		await openTemplates(page);
		const paired = entry(page, name);
		const leaves = entry(page, "Player leaves");
		await expect(leaves).toHaveAccessibleDescription("On · Regular and Maintenance");
		await expect(paired).toHaveAccessibleDescription(pairedOn);

		// Both instances share #chat. Only Dev One has its own maintenance channel.
		await settings(page);
		await clearPicker(page, "Maintenance channel for Default");
		await openTemplates(page);
		await expect(entry(page, "Player joins")).toHaveAccessibleDescription("On · Regular");
		await expect(leaves).toHaveAccessibleDescription(missingDevTwo);
		await expectIcon(leaves, "warning");
		await expect(paired).toHaveAccessibleDescription(pairedOn);
		await expectIcon(paired, "on");
		expect(await writes(page)).toEqual([undefined, undefined]);
	});
}

test("joins and leaves must both be enabled before either paired event is on", async ({page}) => {
	await openDashboard(page, "mixed");
	await openTemplates(page);
	await expect(entry(page, "Player joins")).toHaveAccessibleDescription("On · Maintenance");
	await expect(entry(page, "Player leaves")).toHaveAccessibleDescription("Off");
	const transfer = entry(page, "Player transfer");
	const reconnect = entry(page, "Player reconnect");
	await expect(transfer).toHaveAccessibleDescription("Off · Requires both joins and leaves");
	await expect(reconnect).toHaveAccessibleDescription("Off · Requires both joins and leaves");
	await settings(page);
	await routeCheckbox(page, "Player joins and leaves", "Maintenance").click();
	await openTemplates(page);
	await expect(transfer).toHaveAccessibleDescription(pairedOn);
	await expect(reconnect).toHaveAccessibleDescription(pairedOn);
	expect(await writes(page)).toEqual([undefined, undefined]);
});

test("switching detection off leaves the underlying join and leave routes on", async ({page}) => {
	await openDashboard(page, "mixed");
	await routeCheckbox(page, "Player joins and leaves", "Maintenance").click();
	await page.getByRole("switch", {name: "Detect transfers and reconnects"}).click();
	await openTemplates(page);
	for (const name of ["Player transfer", "Player reconnect"]) {
		await expect(entry(page, name)).toHaveAccessibleDescription("Off · Transfer and reconnect detection is off");
		await expectIcon(entry(page, name), "off");
	}
	await expect(entry(page, "Player joins")).toHaveAccessibleDescription("On · Maintenance");
	await expect(entry(page, "Player leaves")).toHaveAccessibleDescription("On · Maintenance");
	expect(await writes(page)).toEqual([undefined, undefined]);
});

test("a reconnect warns when an instance sends joins and leaves to different channels", async ({page}) => {
	await openDashboard(page, "split-presence");
	await openTemplates(page);
	await expect(entry(page, "Player joins")).toHaveAccessibleDescription("On · Regular");
	await expect(entry(page, "Player leaves")).toHaveAccessibleDescription("On · Maintenance");
	const reconnect = entry(page, "Player reconnect");
	await expect(reconnect).toHaveAccessibleDescription(
		"Needs a shared channel · Use a common channel for joins and leaves on the same instance"
	);
	await expectIcon(reconnect, "warning");
});

test("a transfer needs two instances sharing a channel even when each can reconnect", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const transfer = entry(page, "Player transfer");
	const reconnect = entry(page, "Player reconnect");
	// Both send regular notices, but Dev One uses #chat and Dev Two uses #outpost.
	await expect(transfer).toHaveAccessibleDescription(
		"Needs a shared channel · Use a common channel for joins and leaves across different instances"
	);
	await expectIcon(transfer, "warning");
	await expect(reconnect).toHaveAccessibleDescription(pairedOn);
	await settings(page);
	await page.getByRole("button", {name: "Reset Dev Two to default"}).click();
	await openTemplates(page);
	await expect(transfer).toHaveAccessibleDescription(pairedOn);
	await expectIcon(transfer, "on");
	await expect(reconnect).toHaveAccessibleDescription(pairedOn);
	expect(await writes(page)).toEqual([undefined, undefined]);
});

test("turning off an instance excludes its missing channel until all are off", async ({page}) => {
	await openDashboard(page);
	await clearPicker(page, "Discord channel for Default");
	await openTemplates(page);
	const chat = entry(page, "Player chat");
	await expect(chat).toHaveAccessibleDescription("Needs a channel · No regular channel for Dev One");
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

test("with no instances Templates still shows the host route from Default", async ({page}) => {
	await openDashboard(page, "no-instances");
	await openTemplates(page);
	const chat = entry(page, "Player chat");
	await expect(chat).toHaveAccessibleDescription("No instance routes to preview");
	await expectIcon(chat, "warning");
	await expect(entry(page, "Host connections")).toHaveAccessibleDescription("On · Maintenance");
	await expect(entry(page, "Autosaves")).toHaveAccessibleDescription("Off");
});

async function compactDefaults(page) {
	await page.setViewportSize({width: 320, height: 640});
	await openDashboard(page, "provider-defaults-single");
	await openTemplates(page);
	return page.getByRole("combobox", {name: "Choose a template"});
}

test("the compact chooser explains why a maintenance-only plugin default is off", async ({page}) => {
	const compact = await compactDefaults(page);
	await expect(compact.getByRole("option", {name: "Joined · guard · On"})).toHaveCount(1);
	await expect(compact.getByRole("option", {name: "Griefing found · guard · Off"})).toHaveCount(1);
	await editEvent(page, "Griefing found");
	await expect(compact).toHaveAccessibleDescription("Off · Waiting for a separate maintenance channel");
	await expectIcon(page.locator(".cr-template-summary"), "off");
});

test("a compact warning names missing channels without hover or horizontal scrolling", async ({page}) => {
	const compact = await compactDefaults(page);
	await editEvent(page, "Griefing found");
	await settings(page);
	await page.getByText("Separate maintenance channel", {exact: true}).click();
	await clearPicker(page, "Maintenance channel for Default");
	await openTemplates(page);
	await expect(compact.getByRole("option", {name: "Griefing found · guard · Needs a channel"})).toHaveCount(1);
	await expect(compact).toHaveAccessibleDescription("Needs a channel · No maintenance channel for Dev One, Dev Two");
	await expectIcon(page.locator(".cr-template-summary"), "warning");
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
	expect(await writes(page)).toEqual([undefined, undefined]);
});

async function pendingChat(page) {
	await openDashboard(page);
	await page.goto("/?outage=template-checks&tab=templates&event=CHAT");
	const chat = entry(page, "Player chat");
	await expect(chat).toHaveAccessibleDescription("Checking channels…");
	return chat;
}

test("a direct link replaces the pending spinner with a warning when Discord refuses a channel", async ({page}) => {
	const chat = await pendingChat(page);
	await expectIcon(chat, "checking");
	await expect(entry(page, "Host connections")).toHaveAccessibleDescription("On · Maintenance");
	await page.evaluate(() => window.finishCheck());
	await expect(chat).toHaveAccessibleDescription("Check regular channel access");
	await expectIcon(chat, "warning");
});

test("one verified instance can reconnect while a second is pending or refused", async ({page}) => {
	await pendingChat(page);
	const transfer = entry(page, "Player transfer");
	const reconnect = entry(page, "Player reconnect");
	await expect(reconnect).toHaveAccessibleDescription(pairedOn);
	await expect(transfer).toHaveAccessibleDescription("Checking channels…");
	await page.evaluate(() => window.finishCheck());
	await expect(transfer).toHaveAccessibleDescription("Check regular channel access");
	await expect(reconnect).toHaveAccessibleDescription(pairedOn);
});

test("an empty maintenance picker stays missing while the regular check resolves", async ({page}) => {
	const chat = await pendingChat(page);
	await settings(page);
	await clearPicker(page, "Maintenance channel for Default");
	await openTemplates(page);
	const maintenance = entry(page, "Instance status");
	const missing = "Needs a channel · No maintenance channel for Dev One, Dev Two";
	await expect(maintenance).toHaveAccessibleDescription(missing);
	await page.evaluate(() => window.finishCheck());
	await expect(chat).toHaveAccessibleDescription("Check regular channel access");
	await expect(maintenance).toHaveAccessibleDescription(missing);
	expect(await writes(page)).toEqual([undefined, undefined]);
});

test("a direct link and Settings reuse one lookup per channel, including inherited routes", async ({page}) => {
	const chat = await pendingChat(page);
	await settings(page);
	await openTemplates(page);
	await page.evaluate(() => window.finishCheck());
	await expect(chat).toHaveAccessibleDescription("Check regular channel access");
	await settings(page);
	await openTemplates(page);
	expect(await page.evaluate(() => window.channelChecks)).toBe(3);
	expect(await writes(page)).toEqual([undefined, undefined]);
});

test("hidden instance routes do not hide host delivery", async ({page}) => {
	await openDashboard(page, "hidden-instances");
	await openTemplates(page);
	await expect(entry(page, "Player chat")).toHaveAccessibleDescription("Check access · Instance routes are hidden");
	await expect(entry(page, "Host connections")).toHaveAccessibleDescription("On · Maintenance");
});

test("a direct link reports denied access without requesting channel checks", async ({page}) => {
	await openDashboard(page);
	await page.goto("/?outage=no-channel-check&tab=templates");
	await expect(entry(page, "Player joins"))
		.toHaveAccessibleDescription("Check access · Cannot verify Discord channels");
	await expect(entry(page, "Autosaves")).toHaveAccessibleDescription("Off");
	expect(await page.evaluate(() => window.channelChecks)).toBeUndefined();
});

test("visiting Settings first cannot turn on pairing without lookup permission", async ({page}) => {
	await openDashboard(page);
	await page.goto("/?outage=no-channel-check");
	await page.getByRole("button", {name: "Reset Dev Two to default"}).click();
	await openTemplates(page);
	for (const name of ["Player transfer", "Player reconnect"]) {
		await expect(entry(page, name)).toHaveAccessibleDescription("Check access · Cannot verify Discord channels");
	}
});

test("a direct link names a missing channel without promising checks the reader cannot run", async ({page}) => {
	await openDashboard(page);
	await page.goto("/?outage=no-channel-check-missing&tab=templates&event=CHAT");
	await expect(entry(page, "Player chat"))
		.toHaveAccessibleDescription("Needs a channel · No regular channel for Dev One");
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
