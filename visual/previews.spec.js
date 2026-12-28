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

test("Research Complete puts the full image below the title in both previews", async ({page}) => {
	await openDashboard(page, "native");
	await openTemplates(page);
	await editEvent(page, "Research Complete");
	await previewAll(page);
	const sample = page.locator(".cr-preview-card .cr-research");
	const table = page.getByRole("table", {name: "Discord preview"});
	const reference = table.locator(".cr-achievement img");
	await expect(reference).toBeVisible();
	await expect(reference).toHaveJSProperty("width", 54);
	for (const width of [1366, 390]) {
		await page.setViewportSize({width, height: 900});
		for (const card of [sample, table.locator(".cr-research")]) {
			const title = card.locator("strong");
			const image = card.getByRole("img", {name: "Mining productivity"});
			await expect(title).toHaveText("Research Complete");
			await expect(image).toHaveJSProperty("naturalWidth", 260);
			const label = await title.boundingBox();
			const bounds = await image.boundingBox();
			expect(bounds.y).toBeGreaterThanOrEqual(label.y + label.height);
			expect(bounds.height).toBeCloseTo(bounds.width, 0);
			expect(bounds.width).toBeGreaterThan(54);
			if (width > 400) { expect(bounds.width).toBe(260); }
			expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
		}
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	}
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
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

test("Map switch keeps coordinates and writes only on confirmation", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await editEvent(page, "Player chat");
	const map = page.getByRole("switch", {name: "Map", exact: true});
	const apply = page.getByRole("button", {name: "Apply"});
	await expect(map).toBeChecked();
	await map.press("Space");
	await expect(page.getByRole("img", {name: /Sample Atlas/})).toHaveCount(0);
	await expect(page.locator(".cr-preview-card")).toContainText("Nauvis (-23.5, 18)");
	await apply.click();
	await expect(page.getByRole("row", {name: "Controller Ping maps On Off"})).toBeVisible();
	await page.getByRole("button", {name: "Back to editing"}).click();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await expect(map).not.toBeChecked();
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(map).toBeChecked();
	await map.click();
	await apply.click();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({"chat_relay.ping_maps": "false"});
	await expect(map).not.toBeChecked();
});

test("Map switch explains a missing Atlas share on narrow screens", async ({page}) => {
	await page.setViewportSize({width: 360, height: 800});
	await openDashboard(page, "no-atlas");
	await openTemplates(page);
	await editEvent(page, "Player chat");
	await expect(page.getByText(/operator.*Atlas share/)).toBeVisible();
	await expect(page.getByRole("img", {name: /Sample Atlas/})).toHaveCount(0);
	await expect(page.locator(".cr-preview-card")).toContainText("Nauvis (-23.5, 18)");
	const map = page.getByRole("switch", {name: "Map", exact: true});
	await map.click();
	await map.click();
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test("legacy map previews can return to Coordinates without a phantom edit", async ({page}) => {
	await openDashboard(page, "legacy-pings");
	await openTemplates(page);
	await editEvent(page, "Player chat");
	const modes = page.getByLabel("Ping coordinates", {exact: true});
	await expect(modes.getByRole("radio", {name: "Coordinates"})).toBeChecked();
	const map = page.getByRole("switch", {name: "Map", exact: true});
	await expect(map).toBeChecked();
	await modes.getByText("Off", {exact: true}).click();
	await expect(map).toBeDisabled();
	await modes.getByText("Coordinates", {exact: true}).click();
	const apply = page.getByRole("button", {name: "Apply"});
	await expect(apply).toHaveCount(0);
	await modes.getByText("Off", {exact: true}).click();
	await apply.click();
	await expect(page.getByRole("row", {name: "Controller Ping coordinates Coordinates Off"})).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("Coordinates use only the bundled Atlas sample while editing", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await previewAll(page);
	await editEvent(page, "Player chat");
	const sample = page.getByRole("img", {name: "Sample Atlas map centered on the first ping"});
	await expect(sample.first()).toHaveAttribute("src", /assets\/atlas-sample-[\w-]+\.jpg$/);
	const modes = page.getByLabel("Ping coordinates", {exact: true});
	await expect(modes.getByRole("radio")).toHaveCount(3);
	const info = page.getByRole("button", {name: "About GPS pings"});
	const hint = page.getByRole("tooltip").filter({hasText: "turn Map off"});
	await info.hover();
	await expect(hint).toBeVisible();
	await expect(info).toHaveAccessibleDescription(/turn Map off/);
	await expect(page.locator(".cr-image-popup").getByRole("link")).toHaveCount(0);
	await hint.hover();
	await expect(hint).toBeVisible();
	await page.mouse.move(0, 0);
	await expect(hint).toBeHidden();
	await info.focus();
	await expect(hint).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(hint).toBeHidden();
	await expect(info).toBeFocused();
	await expect(sample).toHaveCount(2);
	await expect(page.locator(".cr-preview-card").getByRole("img", {name: /Sample Atlas/})).toBeVisible();
	await expect(page.getByRole("row", {name: /^Chat /}).getByRole("img", {name: /Sample Atlas/})).toBeVisible();
	await expect(page.getByRole("row", {name: /^Chat /})).toContainText("Nauvis (-23.5, 18)");
	for (const mode of ["Off", "As typed"]) {
		await modes.getByText(mode, {exact: true}).click();
		await expect(sample).toHaveCount(0);
		await expect(page.getByRole("switch", {name: "Map", exact: true})).toBeDisabled();
	}
	await modes.getByText("Coordinates", {exact: true}).click();
	await expect(sample).toHaveCount(2);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
});

test("the sample ping map fits narrow screens and stays with player chat", async ({page}) => {
	await page.setViewportSize({width: 360, height: 800});
	await openDashboard(page);
	await openTemplates(page);
	await editEvent(page, "Player chat");
	await page.getByRole("button", {name: "About GPS pings"}).click();
	await expect(page.getByRole("tooltip").filter({hasText: "turn Map off"})).toBeVisible();
	await page.getByText("Coordinates", {exact: true}).click();
	const sample = page.getByRole("img", {name: /Sample Atlas/});
	await expect(sample).toBeVisible();
	await expect(sample).toHaveJSProperty("naturalWidth", 512);
	await expect(sample).toHaveJSProperty("naturalHeight", 512);
	const bounds = await sample.boundingBox();
	expect(bounds.width).toBeGreaterThan(150);
	expect(bounds.width).toBeCloseTo(bounds.height, 0);
	expect(bounds.x + bounds.width).toBeLessThanOrEqual(360);
	await editEvent(page, "Player joins");
	await expect(sample).toHaveCount(0);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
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
			"https://github.com/PHIDIAS0303/chat_relay/blob/main/docs/item-icons.md#optional-clusterio-asset-library");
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
