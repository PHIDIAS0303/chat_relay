import {expect, test} from "@playwright/test";
import {openDashboard, openTemplates, routeCheckbox, pluginToggle} from "./helpers.js";

for (const width of [1040, 390]) {
	test(`notification groups preserve routes and drafts at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 900});
		await openDashboard(page, "provider-defaults");
		const surface = pluginToggle(page, "surface export");
		const guard = pluginToggle(page, "guard");
		const maintenance = routeCheckbox(page, "Griefing found", "Maintenance");
		const regular = routeCheckbox(page, "Griefing found", "Regular");
		await expect(page.locator(".cr-notices .cr-plugin-toggle")).toHaveText(["guard", "surface export"]);
		await expect(surface).toHaveAttribute("aria-expanded", "false");
		await expect(guard).toHaveAttribute("aria-expanded", "false");
		await expect(maintenance).toBeHidden();
		await guard.press("Enter");
		await expect(maintenance).toBeChecked();
		await expect(routeCheckbox(page, "Joined", "Regular")).toBeChecked();
		await expect(surface).toHaveAttribute("aria-expanded", "false");
		await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
		await regular.click();
		await guard.press("Space");
		await expect(guard.getByTitle("Unsaved change")).toBeVisible();
		await expect(regular).toBeHidden();
		await surface.click();
		await expect(routeCheckbox(page, "Surface export finished", "Regular")).toBeVisible();
		await guard.click();
		await expect(surface).toHaveAttribute("aria-expanded", "true");
		await expect(regular).toBeChecked();
		await page.getByRole("button", {name: "Revert"}).click();
		await expect(regular).not.toBeChecked();
		await expect(maintenance).toBeChecked();
		await guard.click();
		await expect(guard.getByTitle("Unsaved change")).toHaveCount(0);
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
	});
}

test("ordinary notification rows are compact on desktop and keep touch targets on narrow screens", async ({page}) => {
	await page.setViewportSize({width: 1040, height: 900});
	await openDashboard(page);
	const row = page.locator(".cr-notice", {hasText: "Autosaves"});
	const button = row.locator("label", {has: routeCheckbox(page, "Autosaves", "Regular")});
	await expect(row).toBeVisible();
	expect((await row.boundingBox()).height).toBeLessThanOrEqual(44);
	expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(38);
	await page.setViewportSize({width: 390, height: 900});
	expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(42);
});

test("template search reveals matches and the selected event stays open with its draft", async ({page}) => {
	await openDashboard(page, "provider-defaults");
	await openTemplates(page);
	const picker = page.getByRole("complementary");
	const guard = pluginToggle(picker, "guard");
	const surface = pluginToggle(picker, "surface export");
	const joined = picker.getByRole("button", {name: "Joined", exact: true});
	const search = picker.getByRole("searchbox");
	await expect(picker.locator(".cr-plugin-toggle")).toHaveText(["guard", "surface export"]);
	await expect(guard).toHaveAttribute("aria-expanded", "false");
	await expect(surface).toHaveAttribute("aria-expanded", "false");
	await expect(joined).toBeHidden();
	await search.fill("guard");
	await expect(joined).toBeVisible();
	await expect(picker.getByRole("button", {name: "Griefing found"})).toBeVisible();
	await expect(surface).toBeHidden();
	await search.clear();
	await expect(joined).toBeHidden();
	await search.fill("joined");
	await search.press("Enter");
	await expect(search).toHaveValue("");
	await expect(joined).toHaveAttribute("aria-current", "true");
	await expect(surface).toHaveAttribute("aria-expanded", "false");
	const field = page.getByLabel("Joined template", {exact: true});
	await field.fill("Welcome aboard");
	await guard.press("Space");
	await expect(joined).toBeHidden();
	await expect(guard.getByTitle("Unsaved change")).toBeVisible();
	await guard.press("Enter");
	await expect(joined.getByTitle("Unsaved change")).toBeVisible();
	await expect(field).toHaveValue("Welcome aboard");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("keyboard selection in a plugin search keeps focus on the matching template", async ({page}) => {
	await page.setViewportSize({width: 1280, height: 720});
	await openDashboard(page, "provider-defaults");
	await openTemplates(page);
	const picker = page.getByRole("complementary");
	const event = picker.getByRole("button", {name: "Griefing found"});
	await picker.getByRole("searchbox").fill("guard");
	// The group expands after the search renders. Start tabbing once its results are in the tab order.
	await expect(event).toBeVisible();
	await page.keyboard.press("Tab");
	await expect(pluginToggle(picker, "guard")).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(event).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(event).toHaveAttribute("aria-current", "true");
	await expect(event).toBeFocused();
	await expect(event).toBeInViewport({ratio: 1});
	await page.keyboard.press("Tab");
	await expect(picker.getByRole("button", {name: "Joined", exact: true})).toBeFocused();
});

test("editing a notification opens its own plugin in the Templates sidebar", async ({page}) => {
	await openDashboard(page, "provider-defaults");
	await openTemplates(page);
	const picker = page.getByRole("complementary");
	await picker.getByRole("searchbox").fill("guard");
	await page.getByRole("tab", {name: "Settings"}).click();
	await pluginToggle(page, "surface export").click();
	await page.getByRole("button", {name: "Edit Surface export finished template"}).click();
	await expect(picker.getByRole("searchbox")).toHaveValue("");
	await expect(pluginToggle(picker, "surface export")).toHaveAttribute("aria-expanded", "true");
	await expect(pluginToggle(picker, "guard")).toHaveAttribute("aria-expanded", "false");
	await expect(picker.getByRole("button", {name: "Surface export finished", exact: true}))
		.toHaveAttribute("aria-current", "true");
	await pluginToggle(picker, "surface export").click();
	await page.getByRole("tab", {name: "Settings"}).click();
	await page.getByRole("button", {name: "Edit Surface export finished template"}).click();
	await expect(pluginToggle(picker, "surface export")).toHaveAttribute("aria-expanded", "true");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});
