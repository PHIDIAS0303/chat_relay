import {test, expect} from "@playwright/test";
import {openDashboard} from "./helpers.js";
import {button, click, openCommands, pick, saved} from "./commands.js";

test("opening Commands with Enter leaves focus on the tab", async ({page}) => {
	await openDashboard(page, "commands");
	const tab = page.getByRole("tab", {name: "Commands"});
	await tab.press("Enter");
	await expect(button(page, "Add command")).toBeVisible();
	await expect(tab).toBeFocused();
});

test("phone picker keeps focus through consecutive arrow keys", async ({page}) => {
	await page.setViewportSize({width: 390, height: 900});
	const tab = await openCommands(page);
	const picker = tab.getByLabel("Choose a command");
	await picker.press("ArrowDown");
	await expect(tab.getByRole("heading", {name: "/online"})).toBeVisible();
	await expect(picker).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(tab.getByRole("heading", {name: "/speed"})).toBeVisible();
});

test("Escape in search leaves the active edit alone", async ({page}) => {
	const tab = await openCommands(page, "commands-11");
	await click(tab, "Edit command");
	await tab.getByLabel("Description").fill("Unsaved");
	const search = tab.getByLabel("Search commands");
	await search.fill("kick");
	await search.press("Escape");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(tab.getByLabel("Description")).toHaveValue("Unsaved");
});

for (const label of ["Edit access", "Delete…", "Run…", "Cancel"]) {
	test(`closing the dialog opened by ${label} returns focus`, async ({page}) => {
		const tab = await openCommands(page);
		if (label === "Cancel") {
			await click(tab, "Edit command");
			await tab.getByLabel("Description").fill("Unsaved");
		}
		const trigger = button(tab, label);
		await trigger.press("Enter");
		const dialog = page.getByRole("dialog");
		await expect(dialog).toBeVisible();
		const cancel = label === "Cancel" ? "Keep editing" : "Cancel";
		if (label === "Run…") { await button(dialog, "Close").last().click(); } else { await click(dialog, cancel); }
		await expect(dialog).toBeHidden();
		await expect(trigger).toBeFocused();
	});
}

for (const label of ["Edit access", "Delete…", "Run…"]) {
	test(`Back closes ${label} when there are no unsaved edits`, async ({page}) => {
		const tab = await openCommands(page);
		await click(tab, label);
		await expect(page.getByRole("dialog")).toBeVisible();
		await page.evaluate(() => history.back());
		await expect(page.getByRole("tab", {name: "Settings"})).toHaveAttribute("aria-selected", "true");
		await expect(page.getByRole("dialog")).toHaveCount(0);
		expect(await saved(page)).toBeUndefined();
	});
}

test("Run starts in the first parameter, or the instance when there are no parameters", async ({page}) => {
	const tab = await openCommands(page);
	await click(tab, "Run…");
	const dialog = page.getByRole("dialog");
	await expect(dialog.getByLabel("player")).toBeFocused();
	await button(dialog, "Close").last().click();
	await pick(page, "online");
	await click(tab, "Run…");
	await expect(dialog.getByRole("combobox", {name: "Instance"})).toBeFocused();
});

test("Enter on a sidebar menu item cannot silently discard a command", async ({page}) => {
	const tab = await openCommands(page, "commands-sidebar");
	await click(tab, "Edit command");
	await tab.getByLabel("Description").fill("Unsaved");
	const item = page.getByRole("menuitem", {name: "Instances"});
	await item.press("Enter");
	await click(page, "Keep editing");
	await expect(tab.getByLabel("Description")).toHaveValue("Unsaved");
	await item.press("Enter");
	await click(page, "Discard changes");
	await expect(page).toHaveURL(/\/instances$/);
	expect(await saved(page)).toBeUndefined();
});

test("discarding the editor returns to Edit command", async ({page}) => {
	const tab = await openCommands(page);
	await click(tab, "Edit command");
	await tab.getByLabel("Description").fill("Unsaved");
	await click(tab, "Cancel");
	await click(page, "Discard changes");
	await expect(button(tab, "Edit command")).toBeFocused();
});

test("deleting a command moves focus to the remaining command", async ({page}) => {
	const tab = await openCommands(page);
	await click(tab, "Delete…");
	await click(page.getByRole("dialog"), "Delete");
	await expect(tab.getByRole("heading", {name: "/online"})).toBeFocused();
});

test("discarding the first new command returns to Add command", async ({page}) => {
	await page.setViewportSize({width: 390, height: 900});
	const tab = await openCommands(page, "commands-empty");
	await click(tab, "Add command");
	await tab.getByLabel("Description").fill("Unsaved");
	await click(tab, "Cancel");
	await click(page, "Discard changes");
	await expect(button(tab, "Add command")).toBeFocused();
});
