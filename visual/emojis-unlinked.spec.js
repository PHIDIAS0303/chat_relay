import {test, expect} from "@playwright/test";
import {openDashboard, allMatches, openIcons, chooseDestination} from "./helpers.js";

test("other emojis share the filter and keep the catalog selection separate", async ({page}) => {
	const tab = await openIcons(page, "graphics");
	await tab.getByLabel("Iron plate", {exact: true}).check();
	const filter = tab.getByLabel("Filter icons");
	await expect(filter.locator("option")).toContainText([/Unlinked Discord emojis/]);
	await filter.selectOption("other");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeVisible();
	await tab.getByRole("searchbox").fill("wink");
	await expect(tab.getByRole("button", {name: "Rename waving"})).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Rename wink"})).toBeVisible();
	await allMatches(tab).check();
	await expect(tab.getByRole("button", {name: "Remove 1 app emoji"})).toBeEnabled();
	await filter.selectOption("all");
	await tab.getByRole("searchbox").clear();
	await expect(tab.getByLabel("Iron plate", {exact: true})).toBeChecked();
	expect(await page.evaluate(() => window.applied ?? window.renamed)).toBeUndefined();
});

test("other server emojis have separate filtered selections and count only standard slots", async ({page}) => {
	const tab = await openIcons(page, "synced");
	await chooseDestination(page, "Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await tab.getByLabel("Iron plate", {exact: true}).check();
	await tab.getByLabel("Filter icons").selectOption("other");
	await tab.getByRole("searchbox").fill("wink");
	await allMatches(tab).check();
	await tab.getByRole("searchbox").clear();
	await tab.getByRole("checkbox", {name: "waving"}).check();
	await tab.getByRole("button", {name: "Remove 2 server emojis"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("1 server emoji slot");
	await expect(dialog).not.toContainText(":iron_plate:");
	expect(await page.evaluate(() => window.removed)).toBeUndefined();
	await dialog.getByRole("button", {name: "Remove 2 emojis"}).click();
	await expect(tab.getByText("No editable emojis outside Chat Relay.")).toBeVisible();
	expect(await page.evaluate(() => window.removed.map(r => r.oldName))).toEqual(["waving", "wink"]);
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
});

test("leaving a bulk external removal stops the batch and refreshes the original slot count", async ({page}) => {
	const tab = await openIcons(page, "slow-other-remove");
	await tab.getByLabel("Filter icons").selectOption("other");
	await allMatches(tab).check();
	await tab.getByRole("button", {name: "Remove 2 app emojis"}).click();
	await page.getByRole("dialog").getByRole("button", {name: "Remove 2 emojis"}).click();
	await page.waitForFunction(() => Boolean(window.finishOtherRemove));
	await page.goBack();
	await expect(page.getByRole("tab", {name: "Settings"})).toHaveAttribute("aria-selected", "true");
	await page.evaluate(() => window.finishOtherRemove());
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(tab.locator(".ir-stats")).toContainText("1 of 2,000 slots used", {timeout: 1500});
	expect(await page.evaluate(() => window.removed)).toHaveLength(1);
});

test("other emojis are editable without an export and a rename requires an explicit action", async ({page}) => {
	await openDashboard(page, "no-packs");
	await page.getByRole("tab", {name: "Emojis"}).click();
	const tab = page.getByRole("tabpanel", {name: "Emojis"});
	await tab.getByLabel("Filter icons").selectOption("other");
	await expect(tab).toContainText("FactoBot");
	await tab.getByRole("button", {name: "Rename waving"}).click();
	const name = tab.getByRole("textbox", {name: "Emoji name"});
	await name.press("Home");
	await name.press("ArrowRight");
	await name.press("X");
	await expect(name).toHaveValue("wXaving");
	await name.press("Escape");
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeVisible();
	await tab.getByRole("button", {name: "Rename waving"}).click();
	const save = tab.getByRole("button", {name: "Save name"});
	for (const value of ["", "a", "bad name", "a".repeat(33), "WINK", "item_0123abcd"]) {
		await name.fill(value);
		await expect(save).toBeDisabled();
	}
	await name.fill("a".repeat(32));
	await expect(save).toBeEnabled();
	await name.press("Control+a");
	await page.keyboard.insertText("wave_back");
	await expect(name).toHaveValue("wave_back");
	expect(await page.evaluate(() => window.renamed)).toBeUndefined();
	await save.click();
	await expect(tab.getByRole("button", {name: "Rename wave_back"})).toBeVisible();
	await expect(tab.getByRole("region", {name: "Unlinked Discord emojis"}))
		.toContainText("Renamed :waving: to :wave_back:");
	expect(await page.evaluate(() => window.renamed)).toEqual([{oldName: "waving", name: "wave_back"}]);
	expect(await page.evaluate(() => window.applied ?? window.controllerWrites)).toBeUndefined();
});

test("a late rename reply leaves the other destination’s search intact", async ({page}) => {
	const tab = await openIcons(page, "delayed-rename");
	await tab.getByLabel("Filter icons").selectOption("other");
	const query = tab.getByRole("searchbox");
	await query.fill("wav");
	await chooseDestination(page, "Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await tab.getByRole("button", {name: "Rename waving"}).click();
	await tab.getByLabel("Emoji name").fill("hello");
	await tab.getByText("Save name").click();
	await page.waitForFunction(() => Boolean(window.finishRename));
	await page.goBack();
	await expect(tab.locator(".ir-footer")).toContainText("FactoBot");
	await expect(query).toHaveValue("wav");
	await page.evaluate(() => window.finishRename());
	await expect(query).toBeEnabled();
	await expect(query).toHaveValue("wav", {timeout: 1000});
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeEnabled();
	expect(await page.evaluate(() => window.renamed)).toEqual([
		{serverId: "100000000000000001", oldName: "waving", name: "hello"},
	]);
});

test("other emojis use the selected server and recover from a failed rename without replaying it", async ({page}) => {
	await page.setViewportSize({width: 390, height: 900});
	const tab = await openIcons(page, "rename-failure");
	await chooseDestination(page, "Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await tab.getByLabel("Filter icons").selectOption("other");
	await expect(tab).toContainText("Solar");
	await tab.getByRole("button", {name: "Rename waving"}).click();
	await tab.getByLabel("Emoji name").fill("hello");
	await tab.getByText("Save name").click();
	await expect(tab.getByRole("alert")).toBeVisible();
	await tab.getByRole("button", {name: "Refresh"}).click();
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeVisible();
	expect(await page.evaluate(() => window.renamed)).toEqual([
		{serverId: "100000000000000001", oldName: "waving", name: "hello"},
	]);
	expect(await tab.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("removing an emoji requires its own permission even when renaming is allowed", async ({page}) => {
	const tab = await openIcons(page, "no-remove");
	await tab.getByLabel("Filter icons").selectOption("other");
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeVisible();
	await expect(tab.getByRole("button", {name: /Remove/})).toHaveCount(0);
	expect(await page.evaluate(() => window.removed)).toBeUndefined();
});

test("removing an emoji drops the confirmation when removal permission changes", async ({page}) => {
	const tab = await openIcons(page, "remove-revoked");
	await tab.getByLabel("Filter icons").selectOption("other");
	const remove = tab.getByRole("button", {name: "Remove from Discord: waving"});
	const dialog = page.getByRole("dialog");
	await remove.click();
	await expect(dialog).toBeVisible();
	const access = enabled => page.evaluate(detail => {
		window.dispatchEvent(new CustomEvent("remove-access", {detail}));
	}, enabled);
	await access(false);
	await expect(dialog).toHaveCount(0);
	await expect(remove).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeEnabled();
	await expect(tab.getByRole("searchbox")).toBeEnabled();
	await access(true);
	await expect(remove).toBeEnabled();
	await expect(dialog).toHaveCount(0);
	expect(await page.evaluate(() => window.removed)).toBeUndefined();
});

test("removing an app emoji requires explicit confirmation and rereads the current slot count", async ({page}) => {
	const tab = await openIcons(page);
	const filter = tab.getByLabel("Filter icons");
	await filter.selectOption("other");
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeVisible();
	await expect(tab.getByRole("button", {name: /^Remove /})).toHaveCount(2);
	await expect(tab.getByRole("checkbox")).toHaveCount(3);
	await expect(tab.locator(".ir-stats")).toContainText("2 of 2,000 slots used");
	const remove = tab.getByRole("button", {name: "Remove from Discord: waving"});
	const dialog = page.getByRole("dialog");
	await remove.press("Enter");
	await expect(dialog).toContainText(":waving:");
	await expect(dialog).toContainText("FactoBot");
	await expect(dialog).toContainText(/permanently/i);
	await expect(dialog).toContainText(/older messages/i);
	await expect(dialog.getByRole("button", {name: "Cancel"})).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(remove).toBeFocused();
	await remove.click();
	await dialog.getByRole("button", {name: "Cancel"}).click();
	await expect(dialog).toHaveCount(0);
	expect(await page.evaluate(() => window.removed)).toBeUndefined();
	await remove.click();
	await dialog.getByRole("button", {name: "Remove emoji"}).click();
	await expect(tab.locator(".ir-stats")).toContainText("1 of 2,000 slots used");
	await expect(filter).toHaveValue("other");
	await expect(tab.getByRole("button", {name: "Rename wink"})).toBeVisible();
	await expect(remove).toHaveCount(0);
	expect(await page.evaluate(() => window.removed)).toEqual([
		{applicationId: "100000000000000001", id: "300000000000000001", oldName: "waving"},
	]);
	expect(await page.evaluate(() => window.renamed ?? window.applied ?? window.controllerWrites)).toBeUndefined();
});

test("removing a server emoji recovers a lost reply with Refresh and never replays it", async ({page}) => {
	await page.setViewportSize({width: 390, height: 900});
	const tab = await openIcons(page, "lost-remove-reply");
	await chooseDestination(page, "Lunar");
	await expect(tab.locator(".ir-footer")).toContainText("Lunar");
	await tab.getByLabel("Filter icons").selectOption("other");
	await tab.getByRole("button", {name: "Remove from Discord: wink"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Lunar");
	await expect(dialog).toContainText(":wink:");
	await expect(dialog).toContainText("200000000000000001");
	expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	await dialog.getByRole("button", {name: "Remove emoji"}).click();
	await expect(tab.getByRole("alert")).toContainText("Refresh");
	await expect(tab.getByRole("button", {name: /^Remove /})).toHaveCount(0);
	await tab.getByRole("button", {name: "Refresh"}).click();
	await expect(tab.getByRole("button", {name: "Remove from Discord: waving"})).toBeVisible();
	await expect(tab.getByRole("button", {name: "Remove from Discord: wink"})).toHaveCount(0);
	expect(await tab.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	expect(await page.evaluate(() => window.removed)).toEqual([{
		applicationId: "100000000000000001", serverId: "200000000000000001", serverName: "Lunar",
		id: "300000000000000002", oldName: "wink",
	}]);
});

test("removing an emoji is abandoned on Back and a token draft prevents reopening it", async ({page}) => {
	const tab = await openIcons(page);
	await chooseDestination(page, "Lunar");
	await expect(tab.locator(".ir-footer")).toContainText("Lunar");
	await tab.getByLabel("Filter icons").selectOption("other");
	await tab.getByRole("button", {name: "Remove from Discord: waving"}).click();
	await expect(page.getByRole("dialog")).toContainText("Lunar");
	await page.goBack();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(tab.locator(".ir-footer")).toContainText("FactoBot");
	await tab.getByLabel("Filter icons").selectOption("other");
	await tab.getByRole("button", {name: "Remove from Discord: waving"}).click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await page.goBack();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await page.locator("header").getByText("Manage bot").click();
	await page.getByText("Remove token").click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(tab.locator('option[value="other"]')).toBeDisabled();
	await expect(tab.getByRole("button", {name: /^Remove /})).toHaveCount(0);
	expect(await page.evaluate(() => window.removed)).toBeUndefined();
});

test("renaming requires a separate permission and never offers bulk deletion", async ({page}) => {
	const tab = await openIcons(page, "no-rename");
	await expect(tab.locator('option[value="other"]')).toHaveCount(0);
	await expect(tab.getByRole("button", {name: /Unlinked Discord emojis|Desync|Delete/})).toHaveCount(0);
	await expect(tab.getByRole("checkbox", {name: "Nauvis", exact: true})).toBeEnabled();
	expect(await page.evaluate(() => window.externalReads)).toBeUndefined();
});
