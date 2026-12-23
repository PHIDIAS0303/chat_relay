import {test, expect} from "@playwright/test";
import {previewAll, editEvent, previewCount, openDashboard, openTemplates, routeButton} from "./helpers.js";

test("Research Complete controls the announcement while artwork follows availability", async ({page}) => {
	await openDashboard(page, "partial");
	const toggle = routeButton(page, "Research Complete", "Regular");
	await expect(toggle).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByRole("switch", {name: /Show research icons|Research finished|Show quality badges/}))
		.toHaveCount(0);
	await toggle.click();
	await openTemplates(page);
	await previewAll(page);
	const row = page.getByRole("row", {name: /Research Complete/});
	await expect(row.locator("img")).toHaveJSProperty("naturalWidth", 1);
	await expect(row).toContainText("Mining productivity at level 6");
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("row", {name: "Controller Research Complete On Off"})).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.notify_research_finished": "false",
	});
});

test("ping display updates the Chat preview and saves only after review", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await previewAll(page);
	const preview = page.getByRole("table", {name: "Discord preview"});
	const chat = preview.getByRole("row", {name: /^Chat /});
	await editEvent(page, "Player chat");
	const raw = page.getByRole("radio", {name: "As typed"});
	const readable = page.getByRole("radio", {name: "Coordinates", exact: true});
	await expect(readable).toBeChecked();
	await expect(chat).toContainText("Copper is running low 📍 Nauvis (-23.5, 18)");
	await page.getByText("As typed", {exact: true}).click();
	await expect(chat).toContainText("Copper is running low [gps=-23.5,18,nauvis]");
	await expect(preview).not.toContainText("📍");
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(readable).toBeChecked();
	await page.getByText("As typed", {exact: true}).click();
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("row", {name: "Controller Ping coordinates Coordinates As typed"})).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.ping_coordinates": "as-typed",
	});
	await expect(raw).toBeChecked();
});

test("Map preview keeps the coordinates visible without fetching a map while editing", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await previewAll(page);
	await editEvent(page, "Player chat");
	await page.getByLabel("Ping coordinates", {exact: true}).getByText("Map preview", {exact: true}).click();
	await expect(page.getByText(/Atlas adds a 64/)).toBeVisible();
	await expect(page.getByRole("row", {name: /^Chat /})).toContainText("Nauvis (-23.5, 18)");
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("row", {name: "Controller Ping coordinates Coordinates Map preview"})).toBeVisible();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites?.["chat_relay.ping_coordinates"]))
		.toBe("map-preview");
});

test("Pings Off keeps the chat text and leaves the timestamp choice alone", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await previewAll(page);
	await page.getByText("UTC", {exact: true}).click();
	await editEvent(page, "Player chat");
	const pings = page.getByLabel("Ping coordinates", {exact: true});
	await pings.getByText("Off", {exact: true}).click();
	const chat = page.getByRole("row", {name: /^Chat /});
	await expect(chat).toContainText("08:05 - [Nauvis Hub]");
	await expect(chat).toContainText("Copper is running low");
	await expect(chat).not.toContainText(/📍|gps=|-23\.5/);
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("row", {name: "Controller Ping coordinates Coordinates Off"})).toBeVisible();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites?.["chat_relay.ping_coordinates"])).toBe("off");
	await expect(pings.getByRole("radio", {name: "Off"})).toBeChecked();
});

test("image status links to the Asset Library guide without changing settings", async ({page}) => {
	for (const [outage, status] of [
		["", "No catalog images"], ["partial", "Some images missing"],
		["exported", "Images available"], ["artwork", "Images unknown"],
	]) {
		await openDashboard(page, outage);
		const line = page.locator(".cr-status");
		await expect(line).toContainText(status);
		const guide = line.getByRole("link", {name: "Asset Library guide"});
		await expect(guide).toBeHidden();
		const trigger = line.getByRole("button", {name: status});
		await trigger.hover();
		await guide.hover();
		await expect(guide).toBeVisible();
		await expect(guide).toHaveAttribute("href",
			"https://github.com/PHIDIAS0303/chat_relay/blob/main/docs/item-icons.md#optional-clusterio-graphics");
		await expect(guide).toHaveAttribute("target", "_blank");
		await expect(guide).toHaveAttribute("rel", /noreferrer/);
		await trigger.focus();
		await page.keyboard.press("Tab");
		await expect(guide).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(guide).toBeHidden();
		expect(await page.evaluate(() => window.controllerWrites ?? window.applied)).toBeUndefined();
	}
});

test("reports partial exports and ignores the retired research artwork preference", async ({page}) => {
	await openDashboard(page, "partial");
	await page.getByRole("button", {name: "Some images missing"}).focus();
	const tip = page.getByRole("tooltip");
	await expect(tip).toContainText("Space");
	await expect(tip).not.toContainText(/Research icons|Achievement icons|303/);
	await openTemplates(page);
	await previewAll(page);
	const row = page.getByRole("row", {name: /Research Complete/});
	await expect(row.locator("img")).toHaveJSProperty("naturalWidth", 1);
	await expect(row).toContainText("Mining productivity at level 6");
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
});

test("uses an exported achievement directly without requesting the host thumbnail", async ({page}) => {
	await openDashboard(page, "exported");
	await expect(page.getByText("Images available")).toBeVisible();
	await openTemplates(page);
	await previewAll(page);
	await expect(page.locator(".cr-achievement img")).toHaveJSProperty("naturalWidth", 1);
	expect(await page.evaluate(() => window.previewRequests ?? 0)).toBe(0);
});

test("a missing catalog leaves a text-only achievement without a host request", async ({page}) => {
	await openDashboard(page, "artwork");
	await openTemplates(page);
	await previewAll(page);
	const card = page.locator(".cr-achievement");
	await expect(card).toContainText("Getting on track");
	await expect(card.locator("img")).toHaveCount(0);
});

test("an item-only export shows a partial status alongside the iron plate", async ({page}) => {
	await openDashboard(page, "item-only");
	await expect(page.getByLabel("Factorio preview").locator("img")).toBeVisible();
	await page.getByRole("button", {name: "Some images missing"}).focus();
	await expect(page.getByRole("tooltip")).toContainText("Iron plate preview available");
});

test("clock selection updates every row and only edits the draft", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await previewAll(page);
	const messages = page.locator("table .cr-message");
	for (const [mode, prefix] of [["Discord", "3:05 AM - "], ["UTC", "08:05 - "], ["Off", "["]]) {
		await page.getByLabel("Timestamp format", {exact: true}).getByText(mode, {exact: true}).click();
		await expect(messages).toHaveCount(previewCount);
		expect((await messages.allTextContents()).every(line => line.startsWith(prefix))).toBe(true);
	}
	await expect(page.locator(".change-review")).toHaveCount(0);
});
