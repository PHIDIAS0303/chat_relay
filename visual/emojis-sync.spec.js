import {test, expect} from "@playwright/test";
import {png, openDashboard, allMatches, selectItems, openIcons, syncAction, chooseDestination} from "./helpers.js";

test("bulk emoji labels count additions for the selected app or server", async ({page}) => {
	const tab = await openIcons(page);
	for (const type of ["app", "server"]) {
		if (type === "server") { await chooseDestination(page, "Solar"); }
		await expect(syncAction(tab)).toHaveCount(0);
		await tab.getByLabel("Iron plate", {exact: true}).check();
		await expect(syncAction(tab)).toHaveAccessibleName(`Add 1 ${type} emoji`);
		await tab.getByLabel("Processing unit", {exact: true}).check();
		await tab.getByLabel("Nauvis", {exact: true}).check();
		await expect(syncAction(tab)).toHaveAccessibleName(`Add 3 ${type} emojis`);
	}
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

test("destination changes keep searches and filters but clear selections and stale actions", async ({page}) => {
	const tab = await openIcons(page, "graphics");
	const query = tab.getByRole("searchbox");
	const filter = tab.getByLabel("Filter icons");
	await query.fill("iron");
	await filter.selectOption("item");
	await tab.getByLabel("Iron plate", {exact: true}).check();
	await page.evaluate(() => { window.holdInventory = true; });
	await chooseDestination(page, "Solar");
	await page.waitForFunction(() => Boolean(window.releaseInventory));
	await expect(filter).toHaveValue("item", {timeout: 1000});
	await expect(query).toHaveValue("iron");
	await expect(tab.getByRole("progressbar", {name: "App emoji slots in use"})).toHaveCount(0);
	await expect(tab.getByRole("button", {name: /Add 1 (app|server) emoji/})).toHaveCount(0);
	await page.evaluate(() => { window.holdInventory = false; window.releaseInventory(); });
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await expect(filter).toHaveValue("item");
	await expect(query).toHaveValue("iron");
	await expect(tab.getByLabel("Iron plate", {exact: true})).not.toBeChecked();
	await filter.selectOption("other");
	await query.fill("wav");
	await chooseDestination(page, "Lunar");
	await expect(tab.locator(".ir-footer")).toContainText("Lunar");
	await expect(filter).toHaveValue("other");
	await expect(query).toHaveValue("wav");
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeVisible();
	await page.goBack();
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await expect(filter).toHaveValue("other");
	await expect(query).toHaveValue("wav");
	await filter.selectOption("item");
	await expect(query).toHaveValue("wav");
	expect(await page.evaluate(() => window.applied ?? window.removed)).toBeUndefined();
});

test("each catalog type submits a distinct reference", async ({page}) => {
	const tab = await openIcons(page, "categories");
	await tab.getByRole("button", {name: "Available to add"}).click();
	const types = [["Entities", "Small biter"], ["Virtual signals", "Signal A"], ["Fluids", "Crude oil"]];
	for (const [label, name] of types) {
		await tab.getByLabel("Filter icons").selectOption({label}, {timeout: 2000});
		await expect(tab.locator(".ir-list label")).toHaveCount(1);
		await tab.getByRole("checkbox", {name, exact: true}).check();
	}
	await expect(syncAction(tab)).toHaveText("Add 3 app emojis");
	await syncAction(tab).click();
	await expect.poll(() => page.evaluate(() => window.review)).toEqual([
		{category: "fluid", id: "crude-oil"}, {category: "virtual-signal", id: "signal-A"},
		{category: "entity", id: "small-biter"},
	]);
});

test("capacity guidance follows the selected images and clears at the limit", async ({page}) => {
	const tab = await openIcons(page, "graphics");
	await chooseDestination(page, "Solar");
	await tab.getByRole("button", {name: "Available to add"}).click();
	await tab.getByLabel("Iron plate", {exact: true}).check();
	await expect(tab.getByRole("alert")).toHaveCount(0);
	await allMatches(tab).check();
	await expect(tab.getByRole("alert")).toContainText("Selection needs 123 slots. 32 available.");
	await expect(syncAction(tab)).toBeDisabled();
	await tab.getByRole("button", {name: "Clear selection"}).click();
	await expect(tab.getByRole("alert")).toHaveCount(0);
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

test("server messages use the destination name and rows show Discord shortcodes", async ({page}) => {
	const tab = await openIcons(page);
	await chooseDestination(page, "Solar");
	await expect(tab.getByRole("progressbar", {name: "Server emoji slots in use"})).toBeVisible();
	await tab.getByLabel("Iron plate", {exact: true}).check();
	await syncAction(tab).click();
	await expect(tab.getByRole("status")).toContainText("Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await expect(tab).not.toContainText(/100000000000000001|\bsynced\b/i);
	await expect(tab.locator(".ir-list")).toContainText(":iron_plate:");
});

test("Add emoji applies only that row and existing shortcodes can be checked and unchecked", async ({page}) => {
	const tab = await openIcons(page, "badged");
	const existing = tab.getByLabel("Iron plate", {exact: true});
	await existing.check();
	await expect(syncAction(tab)).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Remove 1 app emoji"})).toBeVisible();
	await existing.uncheck();
	expect(await page.evaluate(() => window.applied ?? window.review)).toBeUndefined();
	await existing.check();
	await tab.getByRole("button", {name: "Add emoji for Nauvis", exact: true}).click();
	await expect(tab.getByText(":nauvis:", {exact: true})).toBeVisible();
	await expect(tab.getByRole("status")).toContainText("FactoBot");
	expect(await page.evaluate(() => window.review)).toEqual([{category: "space-location", id: "nauvis"}]);
	await tab.getByRole("searchbox").fill(":iron_plate:");
	await expect(tab.locator(".ir-list code")).toHaveCount(1);
	await existing.check();
	await existing.uncheck();
	await expect(tab.getByText(":iron_plate:", {exact: true})).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites ?? window.renamed)).toBeUndefined();
});

test("a single add leaves unrelated selections intact until a manual refresh", async ({page}) => {
	const tab = await openIcons(page);
	await tab.getByRole("checkbox", {name: "Nauvis", exact: true}).check();
	await tab.getByRole("button", {name: "Add emoji for Iron plate"}).click();
	await expect(tab.getByText(":iron_plate:")).toBeVisible();
	await expect(tab.getByRole("checkbox", {name: "Nauvis", exact: true})).toBeChecked();
	await expect(tab.getByLabel("Iron plate", {exact: true})).not.toBeChecked();
	await expect(syncAction(tab)).toHaveText("Add 1 app emoji");
	await tab.getByRole("button", {name: "Refresh"}).click();
	await expect(tab.getByRole("checkbox", {name: "Nauvis", exact: true})).not.toBeChecked();
	expect(await page.evaluate(() => window.review)).toEqual([{category: "item", id: "iron-plate"}]);
});

test("a lost add reply preserves unrelated selections after verification without another upload", async ({page}) => {
	const tab = await openIcons(page, "lost-add-reply");
	await tab.getByRole("checkbox", {name: "Nauvis"}).check();
	await tab.getByRole("button", {name: "Add emoji for Iron plate"}).click();
	await expect(tab.getByText(":iron_plate:")).toBeVisible();
	await expect(tab.getByRole("checkbox", {name: "Nauvis"})).toBeChecked();
	await expect(syncAction(tab)).toHaveText("Add 1 app emoji");
	expect(await page.evaluate(() => window.addAttempts)).toBe(1);
});

test("same-name servers are distinguishable before a direct add", async ({page}) => {
	await page.setViewportSize({width: 390, height: 900});
	const tab = await openIcons(page, "same-name");
	await page.locator(".ir-title .ant-select-selector").click();
	const choices = page.locator(".ant-select-item-option").filter({hasText: "Solar"});
	await expect(choices).toHaveCount(2);
	await expect(choices).toContainText(["100000000000000001", "200000000000000001"]);
	await choices.nth(1).click();
	await expect(tab.locator(".ir-title")).toContainText("200000000000000001");
	await expect(tab.locator(".ir-footer")).toHaveText(/Solar/);
	await tab.getByRole("button", {name: "Add emoji for Iron plate"}).click();
	await expect(tab.getByText(":iron_plate:")).toBeVisible();
	expect(await page.evaluate(() => window.destination)).toBe("200000000000000001");
	expect(await tab.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("the mod pack opens in the same tab", async ({page}) => {
	const tab = await openIcons(page, "graphics");
	const pack = tab.getByRole("link", {name: "Space Age 2.0"});
	await expect(pack).not.toHaveAttribute("target", "_blank");
	await pack.click();
	await expect(page).toHaveURL(/\/mods\/mod-packs\/7\/view$/);
});

test("opening the mod pack in this tab protects unsaved settings", async ({page}) => {
	await openDashboard(page, "graphics");
	const prefix = page.getByRole("textbox", {name: "In-game prefix"});
	await prefix.fill("[Team]");
	const emojis = page.getByRole("tab", {name: "Emojis"});
	await emojis.click();
	const link = page.getByRole("link", {name: "Space Age 2.0"});
	const dialog = page.getByRole("dialog", {name: "Discard unsaved changes?"});
	await link.click();
	await dialog.getByRole("button", {name: "Cancel"}).click();
	await expect(dialog).toBeHidden();
	await expect(page).toHaveURL(/tab=emojis/);
	await page.getByRole("tab", {name: "Settings"}).click();
	await expect(prefix).toHaveValue("[Team]");
	await emojis.click();
	await link.click();
	await dialog.getByRole("button", {name: "Discard and open"}).click();
	await expect(page).toHaveURL(/\/mods\/mod-packs\/7\/view$/);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("destination heading and breadcrumbs navigate without discarding a draft", async ({page}) => {
	await openDashboard(page, "graphics");
	const prefix = page.getByRole("textbox", {name: "In-game prefix"});
	await prefix.fill("[Team]");
	await page.getByRole("tab", {name: "Emojis"}).click();
	const tab = page.getByRole("tabpanel", {name: "Emojis"});
	const nav = page.getByRole("navigation");
	await expect(nav).toHaveText(/Chat Relay.*Emojis.*FactoBot/);
	await expect(tab.getByRole("heading").locator(".ant-avatar")).toBeVisible();
	await expect(tab.getByRole("link", {name: "Space Age 2.0"})).toHaveAttribute("href", "/mods/mod-packs/7/view");
	await chooseDestination(page, "Solar");
	await expect(nav).toHaveText(/Chat Relay.*Emojis.*Solar/);
	await expect(page).toHaveURL(/server=100000000000000001/);
	await page.goBack();
	await expect(nav).toHaveText(/Chat Relay.*Emojis.*FactoBot/);
	await page.goForward();
	await expect(tab.getByRole("progressbar", {name: "Server emoji slots in use"})).toBeVisible();
	await nav.getByRole("link", {name: "Emojis"}).click();
	await expect(tab.getByRole("progressbar", {name: "App emoji slots in use"})).toBeVisible();
	await nav.getByRole("link", {name: "Chat Relay"}).click();
	await expect(prefix).toHaveValue("[Team]");
	expect(await page.evaluate(() => window.controllerWrites ?? window.applied)).toBeUndefined();
});

test("base icons sync directly and only confirmed entries show Discord names", async ({page}) => {
	const tab = await openIcons(page, "badged");
	await expect(tab.getByLabel("Item quality")).toHaveCount(0);
	await expect(tab.getByText("Review selection")).toHaveCount(0);
	await expect(tab.getByText("New", {exact: true})).toHaveCount(0);
	await expect(tab.locator(".ir-list code")).toHaveCount(2);
	await tab.getByRole("checkbox", {name: "Nauvis", exact: true}).check();
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
	await syncAction(tab).click();
	await expect(tab.locator(".ir-list code")).toHaveCount(3);
	expect(await page.evaluate(() => window.review)).toEqual([{id: "nauvis", category: "space-location"}]);
	await expect(tab.getByRole("checkbox", {name: "Nauvis", exact: true})).toBeEnabled();
});

for (const outage of ["changed-bot", "missing-status", "changed-server"]) {
	test(`stale destination blocks sync until verified again - ${outage}`, async ({page}) => {
		const tab = await openIcons(page, outage);
		if (outage === "changed-server") { await chooseDestination(page, "Solar"); }
		await expect(tab.getByRole("alert")).toContainText("verify the destination");
		await expect(syncAction(tab)).toHaveCount(0);
		expect(await page.evaluate(() => window.applied ?? window.review)).toBeUndefined();
		await tab.getByRole("button", {name: "Refresh"}).click();
		if (outage === "missing-status") {
			await expect(tab.getByRole("alert")).toContainText("verify the destination");
			return;
		}
		await tab.getByRole("button", {name: "All", exact: true}).click();
		await tab.getByRole("checkbox", {name: "Nauvis", exact: true}).check();
		const name = outage === "changed-bot" ? "ReplacementBot" : "Solar Two";
		await expect(syncAction(tab)).toHaveAttribute("title", `Add to ${name}`);
		await expect(syncAction(tab)).toHaveText(outage === "changed-bot" ? "Add 1 app emoji" : "Add 1 server emoji");
		await syncAction(tab).click();
		await expect(tab.getByText(/Created 1 emoji/)).toBeVisible();
	});
}

test("keep the search in view after sync to show the resulting status", async ({page}) => {
	const tab = await openIcons(page, "graphics");
	await tab.getByRole("searchbox").fill("sample-102");
	await allMatches(tab).check();
	await syncAction(tab).click();
	await expect(tab.getByText(/Created 1 emoji/)).toBeVisible();
	await expect(tab.getByRole("searchbox")).toHaveValue("sample-102");
	await expect(tab.locator(".ir-list label")).toHaveCount(1);
	await expect(tab.locator(".ir-list")).toContainText(":sample_102:");
});

test("bot and server artwork appears in the heading and menu when Discord supplies images", async ({page}) => {
	await openDashboard(page, "avatars");
	await page.route("https://cdn.discordapp.com/**", route => route.fulfill({
		body: Buffer.from(png, "base64"), contentType: "image/png",
	}));
	await page.getByRole("tab", {name: "Emojis"}).click();
	const title = page.locator(".ir-title");
	await expect(title.locator("img")).toHaveAttribute("src", /avatars\/100000000000000001\/avatar/);
	await chooseDestination(page, "Lunar");
	await expect(title.locator("img")).toHaveAttribute("src", /icons\/200000000000000001\/moon/);
	await expect(page.getByRole("navigation")).toContainText("Lunar");
	await page.reload();
	await expect(page.getByRole("navigation")).toContainText("Lunar");
	await expect(page.getByRole("progressbar", {name: "Server emoji slots in use"})).toBeVisible();
});

test("one click sync checks the current pack and destination first", async ({page}) => {
	const tab = await openIcons(page, "multiple-packs");
	await tab.getByLabel("Artwork source").selectOption("12");
	await selectItems(tab);
	await expect(syncAction(tab)).toHaveText("Add 2 app emojis");
	await syncAction(tab).click();
	await expect(tab.getByText(/Created 2 emojis/)).toBeVisible();
	expect(await page.evaluate(() => [window.applied, window.iconPack, window.review])).toEqual([
		"review", 12, [{category: "item", id: "iron-plate"}, {category: "item", id: "processing-unit"}],
	]);
	await expect(tab.locator(".ir-list code")).toHaveCount(2);
});

test("a token draft pauses sync without discarding the artwork source or selection", async ({page}) => {
	const tab = await openIcons(page, "multiple-packs");
	await tab.getByLabel("Artwork source").selectOption("12");
	await selectItems(tab);
	await expect(syncAction(tab)).toBeEnabled();
	await page.getByRole("tab", {name: "Settings"}).click();
	await page.locator("header").getByText("Manage bot").click();
	await page.getByText("Remove token").click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(tab.getByLabel("Artwork source")).toHaveValue("12");
	await expect(syncAction(tab)).toBeDisabled();
	await expect(tab.locator('option[value="other"]')).toBeDisabled();
	await page.getByRole("tab", {name: "Settings"}).click();
	await page.getByText("Undo removal").click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(syncAction(tab)).toBeEnabled();
	await expect(tab.getByText("2 selected")).toBeVisible();
	expect(await page.evaluate(() => window.applied ?? window.review)).toBeUndefined();
});

test("leaving while preflight is pending cancels the direct action", async ({page}) => {
	const tab = await openIcons(page, "delayed");
	await selectItems(tab);
	await syncAction(tab).click();
	await expect(tab.getByText("Checking…")).toBeDisabled();
	await page.getByRole("tab", {name: "Settings"}).click();
	await expect(page.getByRole("tabpanel", {name: "Settings"})).toBeVisible();
	await page.evaluate(() => window.finishPlan());
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(syncAction(tab)).toBeEnabled();
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

for (const width of [1040, 390]) {
	test(`bulk checkbox only toggles matching eligible icons at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const tab = await openIcons(page, "mixed-icons");
		const box = allMatches(tab);
		const list = tab.getByRole("group", {name: "Factorio icons"});
		await expect(tab.getByText("Select pilot")).toHaveCount(0);
		await expect(tab.getByText("Chat preview")).toHaveCount(0);
		await expect(list.getByLabel("Broken", {exact: true}).locator("..").locator(".ir-placeholder")).toBeVisible();
		await tab.getByLabel("Nauvis", {exact: true}).check();
		await expect(box).toHaveJSProperty("indeterminate", true);
		const search = tab.getByRole("searchbox");
		await search.fill("wire");
		await expect(box).not.toBeChecked();
		await box.press("Space");
		await expect(box).toBeChecked();
		await expect(tab.getByText("2 selected", {exact: true})).toBeVisible();
		await search.fill("no-such-icon");
		await expect(box).toBeDisabled();
		await search.clear();
		await tab.getByLabel("Filter icons").selectOption("item");
		await expect(box).toHaveJSProperty("indeterminate", true);
		await box.check();
		await expect(list.locator("tbody").getByRole("checkbox", {checked: true})).toHaveCount(5);
		await expect(tab.getByText("6 selected", {exact: true})).toBeVisible();
		await box.uncheck();
		await expect(tab.getByText("1 selected", {exact: true})).toBeVisible();
		await tab.getByRole("button", {name: /1 selected/}).click();
		await expect(list.locator("tbody").getByRole("checkbox", {checked: true})).toHaveCount(1);
		await expect(list).toContainText("Nauvis");
		await tab.getByRole("button", {name: "Clear selection"}).click();
		await expect(syncAction(tab)).toHaveCount(0);
		await expect(tab.getByLabel("Filter icons")).toHaveValue("item");
		await tab.getByLabel("Filter icons").selectOption("all");
		await expect(list.getByRole("checkbox", {name: "Nauvis", exact: true})).toBeVisible();
		await selectItems(tab);
		await syncAction(tab).click();
		expect(await page.evaluate(() => window.review.map(r => r.id).sort())).toEqual(
			["copper-plate", "iron-plate", "processing-unit", "wire"]);
		await expect(tab.getByText(/Created 4 emojis/)).toBeVisible();
	});

	test(`server destination has its own capacity and action at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const tab = await openIcons(page);
		await selectItems(tab);
		await chooseDestination(page, "Solar");
		await expect(tab.getByRole("progressbar", {name: "Server emoji slots in use"})).toBeVisible();
		await expect(tab.locator(".ir-stats")).toContainText("18 of 50 slots used");
		await expect(tab.getByRole("button", {name: "Clear selection"})).toHaveCount(0);
		await expect(tab.getByLabel("Item quality")).toHaveCount(0);
		await tab.getByRole("checkbox", {name: "Iron plate", exact: true}).check();
		await expect(syncAction(tab)).toHaveText("Add 1 server emoji");
		await expect(tab.locator(".ir-stats")).toContainText("18 of 50 slots used");
		await expect(tab.locator(".ir-stats")).toContainText("+1 pending → 19");
		await chooseDestination(page, "FactoBot");
		await expect(tab.getByRole("progressbar", {name: "App emoji slots in use"})).toBeVisible();
		expect(await page.evaluate(() => window.applied ?? window.review)).toBeUndefined();
		await chooseDestination(page, "Lunar");
		await tab.getByRole("checkbox", {name: "Iron plate", exact: true}).check();
		await syncAction(tab).click();
		await expect(tab.getByText(/Created 1 emoji/)).toBeVisible();
		await expect(tab.locator(".ir-stats")).toContainText("19 of 50 slots used");
		await expect(tab.locator(".ir-list")).toContainText(":iron_plate:");
		expect(await page.evaluate(() => window.job.serverId)).toBe("200000000000000001");
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
		expect(await tab.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	});
}

test("the app remains available when server management is not granted", async ({page}) => {
	const tab = await openIcons(page, "app-only");
	await expect(tab.getByRole("combobox", {name: "Destination"})).toHaveCount(0);
	await expect(tab.getByRole("progressbar", {name: "App emoji slots in use"})).toBeVisible();
	await expect(tab.getByLabel("Iron plate", {exact: true})).toBeEnabled();
});

test("unavailable servers and missing permissions never substitute app slots", async ({page}) => {
	for (const reason of ["cannot-create", "missing-server", "other-server"]) {
		const tab = await openIcons(page, reason);
		await chooseDestination(page, "Solar");
		if (reason === "other-server") {
			await selectItems(tab);
			await syncAction(tab).click();
		}
		await expect(tab.getByRole("alert")).toContainText(/Create Expressions|server emojis|Refresh and try/);
		await expect(tab.getByRole("progressbar", {name: "App emoji slots in use"})).toHaveCount(0);
		await expect(tab.getByRole("button", {name: /Add to Solar|Confirm sync/})).toHaveCount(0);
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
	}
});

for (const width of [1040, 390]) {
	test(`mixed base items and locations sync together at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const tab = await openIcons(page, "graphics");
		await allMatches(tab).check();
		await expect(tab.getByText("123 selected")).toBeVisible();
		await tab.getByLabel("Filter icons").selectOption("space-location");
		await expect(tab.getByRole("checkbox", {name: "Nauvis", exact: true})).toBeChecked();
		await tab.getByRole("button", {name: "Clear selection"}).click();
		await tab.getByRole("checkbox", {name: "Nauvis", exact: true}).check();
		await tab.getByLabel("Filter icons").selectOption("item");
		await tab.getByRole("checkbox", {name: "Iron plate", exact: true}).check();
		await syncAction(tab).click();
		await expect(tab.getByText(/Created 2 emojis/)).toBeVisible();
		expect(await page.evaluate(() => window.review)).toEqual([
			{category: "item", id: "iron-plate"}, {category: "space-location", id: "nauvis"},
		]);
	});
}

test("selection over capacity can be reduced and retried on the same page", async ({page}) => {
	const tab = await openIcons(page, "capacity");
	await selectItems(tab);
	await syncAction(tab).click();
	await expect(tab.getByRole("alert")).toContainText("needs 2 slots");
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
	await tab.getByRole("checkbox", {name: "Iron plate", exact: true}).uncheck();
	await syncAction(tab).click();
	await expect(tab.getByText(/Created 1 emoji/)).toBeVisible();
});

test("a completion response alone never marks a row synced", async ({page}) => {
	const tab = await openIcons(page, "unverified");
	await selectItems(tab);
	await syncAction(tab).click();
	await expect(tab.getByText(/Created 2 emojis/)).toBeVisible();
	await expect(tab.locator(".ir-list code")).toHaveCount(0);
	await expect(tab.getByRole("checkbox", {name: "Iron plate", exact: true})).toBeEnabled();
});

test("a recovered server job keeps the correct destination and artwork source after stopping", async ({page}) => {
	await openDashboard(page, "multiple-packs");
	await page.evaluate(() => {
		window.job = {
			id: "job", state: "running", serverId: "200000000000000001", serverName: "Lunar",
			packId: 12, total: 2, created: 1,
		};
	});
	await page.getByRole("tab", {name: "Emojis"}).click();
	const tab = page.getByRole("tabpanel", {name: "Emojis"});
	await tab.getByText("Stop after current icon").click();
	await expect(tab.getByText(/Stopped after 1/)).toBeVisible();
	await expect(tab.locator(".ir-title")).toContainText("Lunar");
	await expect(tab.getByLabel("Artwork source")).toHaveValue("12");
	await expect(tab.getByRole("progressbar", {name: "Server emoji slots in use"})).toBeVisible();
	await selectItems(tab);
	await expect(syncAction(tab)).toHaveText("Add 2 server emojis");
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

test("a sync can be re-opened and stopped between uploads during a token draft", async ({page}) => {
	const dialog = await openIcons(page, "progress");
	await selectItems(dialog);
	await syncAction(dialog).click();
	await expect(dialog.getByText(/1 of 2 uploaded/)).toBeVisible();
	await page.getByRole("tab", {name: "Settings"}).click();
	await expect(dialog).toHaveCount(0);
	await page.locator("header").getByText("Manage bot").click();
	await page.getByText("Remove token").click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(dialog.getByText(/1 of 2 uploaded/)).toBeVisible();
	await dialog.getByText("Stop after current icon").click();
	await expect(dialog.getByText(/Stopped after 1/)).toBeVisible();
	await selectItems(dialog);
	await expect(syncAction(dialog)).toBeDisabled();
	await page.getByRole("tab", {name: "Settings"}).click();
	await page.getByRole("button", {name: "Revert"}).click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(syncAction(dialog)).toBeEnabled();
});

for (const reason of ["stale", "mismatch", "blocked", "expired"]) {
	test(`a ${reason} sync plan cannot start an upload`, async ({page}) => {
		const tab = await openIcons(page, reason);
		await selectItems(tab);
		await syncAction(tab).click();
		await expect(tab.getByRole("alert")).toContainText("Refresh and try again");
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
	});
}
