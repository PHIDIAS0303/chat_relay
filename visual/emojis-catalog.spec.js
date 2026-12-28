import {test, expect} from "@playwright/test";
import {openDashboard, allMatches, selectItems, openIcons, syncAction, chooseDestination} from "./helpers.js";

test("emoji management works without an instance and keeps settings drafts", async ({page}) => {
	await openDashboard(page, "no-instances");
	const prefix = page.getByRole("textbox", {name: "In-game prefix"});
	await prefix.fill("[Team]");
	const emojis = page.getByRole("tab", {name: "Emojis"});
	await expect(emojis).toBeVisible();
	await emojis.click();
	const tab = page.getByRole("tabpanel", {name: "Emojis"});
	await tab.getByRole("button", {name: "Available to add"}).click();
	await expect(tab.getByRole("searchbox")).toBeVisible();
	await expect(tab.getByRole("combobox", {name: /Instance|Artwork source/})).toHaveCount(0);
	await expect(tab).toContainText("Pack 7");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(page.getByRole("table", {name: "Channel routing"})).toHaveCount(0);
	await tab.getByRole("checkbox", {name: "Iron plate"}).check();
	await page.getByRole("tab", {name: "Settings"}).click();
	await expect(prefix).toHaveValue("[Team]");
	await emojis.click();
	await expect(tab.getByRole("checkbox", {name: "Iron plate"})).toBeChecked();
	expect(await page.evaluate(() => window.controllerWrites ?? window.applied ?? window.review)).toBeUndefined();
});

test("search for an unlinked emoji respects the selected type's localized name", async ({page}) => {
	const tab = await openIcons(page, "cross-category");
	await tab.getByRole("button", {name: "On Discord"}).click();
	await tab.getByRole("searchbox").fill("placed");
	const rename = tab.getByRole("button", {name: "Rename steel_chest"});
	await tab.getByLabel("Filter icons").selectOption("entity");
	await expect(rename).toBeVisible();
	await tab.getByLabel("Filter icons").selectOption("item");
	await expect(rename).toHaveCount(0, {timeout: 1200});
});

test("Parameters groups shared icons once and keeps the underlying bulk actions distinct", async ({page}) => {
	const tab = await openIcons(page, "parameters");
	const filter = tab.getByLabel("Filter icons");
	const rows = tab.getByRole("table", {name: "Factorio emojis"}).locator("tbody tr");
	await expect(rows).toHaveCount(21);
	await filter.selectOption({label: "Parameters"}, {timeout: 1500});
	await expect(rows).toHaveCount(14);
	await expect(tab.getByRole("button", {name: "Rename signal_fuel_parameter"})).toBeVisible();
	await tab.getByRole("button", {name: "On Discord"}).click();
	await expect(rows).toHaveCount(10);
	await allMatches(tab).check();
	await tab.getByRole("button", {name: "Remove 10 app emojis"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog.locator(".ir-linked li")).toHaveCount(30);
	await dialog.getByRole("button", {name: "Cancel"}).click();
	await tab.getByRole("button", {name: "Clear selection"}).click();
	await tab.getByRole("button", {name: "Available to add"}).click();
	await expect(rows).toHaveCount(4);
	await allMatches(tab).check();
	await expect(syncAction(tab)).toHaveText("Add 4 app emojis");
	await filter.selectOption("virtual-signal");
	await expect(rows).toHaveCount(1);
	await expect(rows).toContainText("Explosion");
	await expect(tab).toContainText("4 hidden");
	await syncAction(tab).click();
	await expect.poll(() => page.evaluate(() => window.review)).toEqual(
		["fluid", "fuel", "item", "signal"].map(kind => ({category: "virtual-signal", id: `signal-${kind}-parameter`}))
	);
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
});

test("Parameters is exclusive to known IDs and still searchable in All types", async ({page}) => {
	const tab = await openIcons(page, "parameters");
	const filter = tab.getByLabel("Filter icons");
	const rows = tab.locator(".ir-list tbody tr");
	for (const [value, count, label] of [
		["item", 3, "Parameter 10"], ["entity", 1, "Parameter reader"], ["fluid", 1, "Crude oil"],
		["virtual-signal", 1, "Explosion"],
	]) {
		await filter.selectOption(value);
		await expect(rows).toHaveCount(count);
		await expect(tab.locator(".ir-list")).toContainText(label);
	}
	await expect(tab.getByRole("button", {name: "Rename signal_fuel_parameter"})).toHaveCount(0);
	await filter.selectOption("all");
	await tab.getByRole("searchbox").fill("parameter_0");
	await expect(rows).toHaveCount(1);
	await expect(rows).toContainText("Parameter 0");
	expect(await page.evaluate(() => window.removedIcons ?? window.review)).toBeUndefined();
});

test("unused locations stay out of the catalog and bulk selection", async ({page}) => {
	const tab = await openIcons(page, "old-artwork");
	const type = tab.getByLabel("Filter icons");
	await type.selectOption("space-location");
	await expect(tab.getByRole("checkbox", {name: "Nauvis"})).toBeVisible();
	await expect(tab).not.toContainText("Surfexp gateway");
	await type.selectOption("all");
	await tab.getByRole("button", {name: "On Discord"}).click();
	await allMatches(tab).check();
	await expect(tab).toContainText("3 selected");
	await tab.getByRole("button", {name: "Remove 2 app emojis"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Removed");
	await expect(dialog).not.toContainText("Surfexp gateway");
	await dialog.getByRole("button", {name: "Cancel"}).click();
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
});

test("a shared row identifies the matching category and keeps one selection", async ({page}) => {
	const tab = await openIcons(page, "cross-category");
	await tab.getByRole("button", {name: "Available to add"}).click();
	const filter = tab.getByLabel("Filter icons");
	await filter.selectOption("entity");
	await expect(tab.locator(".ir-list tbody tr")).toContainText("Steel chest (placed)", {timeout: 1500});
	await expect(tab.getByRole("checkbox", {name: "Steel chest"})).toHaveAccessibleDescription("Entity");
	await tab.getByRole("checkbox", {name: "Steel chest"}).check();
	await filter.selectOption("item");
	await expect(tab.getByRole("checkbox", {name: "Steel chest"})).toBeChecked();
	await expect(syncAction(tab)).toHaveText("Add 1 app emoji");
	await expect(tab.getByRole("checkbox", {name: "Steel chest"})).toHaveAccessibleDescription("Item");
	await expect(tab.locator(".ir-list label", {hasText: "Steel chest"})).toHaveAttribute("title", "steel-chest");
	await syncAction(tab).click();
	await expect.poll(() => page.evaluate(() => window.review)).toEqual([
		{category: "item", id: "steel-chest"}, {category: "entity", id: "steel-chest"},
	]);
});

test("the catalog identifies Discord status, shared artwork and the destination of removal", async ({page}) => {
	const tab = await openIcons(page, "aliases");
	await tab.getByRole("button", {name: "On Discord"}).click();
	const table = tab.getByRole("table", {name: "Factorio emojis"});
	await expect(table.getByRole("columnheader")).toHaveText([
		"Factorio object", "Discord emoji", "Actions",
	]);
	const row = table.getByRole("row").filter({hasText: ":iron_plate:"});
	await expect(row.getByText("On Discord")).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Shared", exact: true})).toHaveCount(0);
	await expect(row.getByRole("button", {name: /Shared image for/})).toHaveCount(0);
	await row.getByRole("button", {name: /Remove from Discord/}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("The Factorio artwork stays in the mod pack");
	await expect(dialog).toContainText("3 entries across 2 mod packs");
	await expect(dialog).toContainText("Linked objects in this pack");
	await expect(dialog).toContainText("Iron plate");
	await expect(dialog).toContainText("Plate copy");
	await dialog.getByRole("button", {name: "Cancel"}).click();
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
});

test("shared artwork distinguishes linked objects on a phone and reports the full removal scope", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	const tab = await openIcons(page, "aliases");
	await tab.getByRole("button", {name: "On Discord"}).click();
	const action = tab.getByRole("button", {name: "Remove from Discord for Iron plate"});
	expect(await action.evaluate(el => el.clientHeight < 2 * parseFloat(getComputedStyle(el).lineHeight))).toBe(true);
	expect(await tab.locator(".ir-list").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	await action.click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText(":iron_plate:");
	await expect(dialog).toContainText("1 app emoji slot");
	await expect(dialog.locator(".ir-linked li")).toHaveText(["Iron plateItem", "Plate copyItem"]);
	await expect(dialog).toContainText("3 entries across 2 mod packs");
	expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	await dialog.getByRole("button", {name: "Close"}).press("Escape");
	await expect(dialog).toBeHidden();
	expect(await page.evaluate(() => window.review ?? window.removedIcons)).toBeUndefined();
});

test("empty categories do not imply that Discord has no editable emojis", async ({page}) => {
	const tab = await openIcons(page, "categories");
	await tab.getByRole("button", {name: "On Discord"}).click();
	await tab.getByLabel("Filter icons").selectOption("entity");
	await expect(tab.getByText("No matching emojis.")).toBeVisible({timeout: 1500});
	await expect(allMatches(tab)).toHaveCount(0);
	await tab.getByLabel("Filter icons").selectOption("other");
	await expect(tab.getByRole("button", {name: "Rename wink"})).toBeVisible();
});

test("an unlinked planet stays distinct from the pack entry and unrelated emojis", async ({page}) => {
	const tab = await openIcons(page, "categories");
	await tab.getByRole("button", {name: "On Discord"}).click();
	await expect(tab).not.toContainText("Non-Factorio emoji", {timeout: 1200});
	await tab.getByLabel("Filter icons").selectOption("space-location");
	await expect(tab.getByRole("button", {name: "Rename nauvis"})).toBeVisible();
	await expect(tab.getByRole("button", {name: "Remove from Discord: wink"})).toHaveCount(0);
	await expect(tab).toContainText("Unlinked");
	await expect(tab.getByRole("button", {name: "Remove from Discord for Nauvis"})).toHaveCount(0);
	await tab.getByRole("button", {name: "Available to add"}).click();
	await expect(tab.getByRole("button", {name: "Add emoji for Nauvis"})).toBeVisible();
	expect(await page.evaluate(() => window.applied ?? window.renamed ?? window.removed)).toBeUndefined();
});

test("grouped images keep their aliases and filters across destinations", async ({page}) => {
	const tab = await openIcons(page, "shared-art");
	await tab.getByRole("button", {name: "Available to add"}).click();
	await tab.getByLabel("Filter icons").selectOption("item");
	await tab.getByRole("searchbox").fill(":steam_engine:");
	await expect(tab.locator(".ir-list label")).toHaveCount(1);
	await expect(tab.locator(".ir-list")).toContainText("Changed");
	await expect(tab.locator(".ir-list")).toContainText("Steam engine");
	await tab.getByRole("searchbox").fill("burner generator");
	await expect(tab.locator(".ir-list")).toContainText("Burner generator");
	await tab.getByRole("searchbox").fill(":steam_engine:");
	await allMatches(tab).check();
	await expect(syncAction(tab)).toHaveText("Add 1 app emoji");
	await chooseDestination(page, "Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await expect(tab.getByRole("searchbox")).toHaveValue(":steam_engine:");
	await expect(tab.getByLabel("Filter icons")).toHaveValue("item");
	await expect(tab.getByRole("button", {name: "Available to add"})).toHaveAttribute("aria-pressed", "true");
	await expect(allMatches(tab)).not.toBeChecked();
	await allMatches(tab).check();
	await expect(tab).toContainText("31 slots free after adding");
	await syncAction(tab).click();
	await expect.poll(() => page.evaluate(() => window.review?.map(row => row.id)))
		.toEqual(["steam-engine", "burner-generator"]);
});

test("search stays narrow across types and hidden unlinked selections can be inspected", async ({page}) => {
	const tab = await openIcons(page, "synced");
	const query = tab.getByRole("searchbox");
	const filter = tab.getByLabel("Filter icons");
	await query.fill(":wink:");
	await filter.selectOption("other");
	await expect(query).toHaveValue(":wink:");
	await allMatches(tab).check();
	await expect(tab.getByRole("button", {name: "Remove 1 app emoji"})).toBeEnabled();
	await filter.selectOption("item");
	await filter.selectOption("other");
	await query.fill("wav");
	await tab.getByRole("button", {name: /1 selected.*1 hidden/}).click();
	await expect(tab.getByRole("checkbox", {name: "wink"})).toBeChecked();
	await expect(tab.getByRole("checkbox", {name: "waving"})).toHaveCount(0);
	await tab.getByRole("button", {name: "Back to list"}).click();
	await expect(query).toHaveValue("wav");
	expect(await page.evaluate(() => window.removed)).toBeUndefined();
});

test("no catalog calmly gives a setup step and refresh picks up new artwork", async ({page}) => {
	await openDashboard(page, "no-packs");
	await page.getByRole("tab", {name: "Emojis"}).click();
	const status = page.getByRole("status").filter({hasText: "No artwork available"});
	await expect(status).toContainText("Chat, notifications and emojis already added keep working");
	await expect(status.getByRole("link", {name: "set up a catalog"})).toHaveAttribute("href", /item-icons\.md/);
	await expect(page.getByRole("tabpanel", {name: "Emojis"}).getByRole("alert")).toHaveCount(0);
	await page.getByRole("button", {name: "Refresh"}).click();
	await expect(page.getByText("Pack 7", {exact: true})).toBeVisible();
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

test("an unreadable pack does not block another source", async ({page}) => {
	await openDashboard(page, "broken-pack");
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(page.getByRole("alert")).toContainText("Couldn’t read the registry");
	await page.getByLabel("Artwork source").selectOption("12");
	await expect(page.getByText("Pack 12", {exact: true})).toBeVisible();
	await expect(page.getByRole("alert")).toHaveCount(0);
});

test("keyboard navigation keeps focus on the artwork source", async ({page}) => {
	const tab = await openIcons(page, "multiple-packs");
	const source = tab.getByLabel("Artwork source");
	await source.press("ArrowDown");
	await expect(tab.getByText("Pack 12", {exact: true})).toBeVisible();
	await expect(source).toBeFocused();
	await source.press("ArrowUp");
	await expect(tab.getByText("Pack 7", {exact: true})).toBeVisible();
	await expect(source).toBeFocused();
});

test("pack links require permission to open the mod pack", async ({page}) => {
	const tab = await openIcons(page, "no-subscribe");
	await expect(tab.locator(".ir-pack")).toContainText("Pack 7");
	await expect(tab.getByRole("link")).toHaveCount(0);
});

test("without mod pack access the tab makes no inventory requests", async ({page}) => {
	await openDashboard(page, "no-access");
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(page.getByText(/Viewing emojis requires/)).toBeVisible();
	await expect(page.getByRole("switch", {name: "Show quality badges"})).toHaveCount(0);
	expect(await page.evaluate(() => window.packReads)).toBeUndefined();
});

test("missing thumbnails use a placeholder before and after sync", async ({page}) => {
	const tab = await openIcons(page, "");
	await expect(tab.locator(".ir-placeholder")).toHaveCount(3);
	await selectItems(tab);
	await syncAction(tab).click();
	await expect(tab.getByText(/Created 2 emojis/)).toBeVisible();
	await expect(tab.getByLabel("Filter icons")).toHaveValue("item");
	await expect(tab.locator(".ir-placeholder")).toHaveCount(2);
	await tab.getByLabel("Filter icons").selectOption("all");
	await expect(tab.locator(".ir-placeholder")).toHaveCount(3);
});

test("catalog previews never fetch the Clusterio spritesheet", async ({page}) => {
	const sheets = [];
	page.on("request", request => {
		if (request.url().includes("/static/spritesheet.")) { sheets.push(request.url()); }
	});
	const tab = await openIcons(page, "graphics");
	await expect(tab.locator(".ir-sprite img").first()).toBeVisible();
	expect(sheets).toEqual([]);
});

test("stale Graphics thumbnails offer a refresh without submitting an upload", async ({page}) => {
	const dialog = await openIcons(page, "expired-graphics");
	await expect(dialog.getByRole("alert")).toContainText("Refresh to check the latest catalog");
	await dialog.getByRole("button", {name: "Refresh"}).click();
	await expect(dialog.getByRole("alert")).toHaveCount(0);
	await expect(dialog.locator(".ir-sprite img").first()).toBeVisible();
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

for (const width of [1040, 390]) {
	test(`emoji tab at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 900});
		const tab = await openIcons(page, "graphics");
		await tab.getByRole("searchbox").fill("plate");
		await tab.getByRole("checkbox", {name: "Iron plate"}).check();
		await expect(tab.locator(".ir-sprite img").first()).toBeVisible();
		await expect(tab.getByText("Chat preview")).toHaveCount(0);
		await expect(tab.getByRole("progressbar", {name: "App emoji slots in use"})).toBeVisible();
		await expect(tab.locator(".ir-stats")).toContainText("2 of 2,000 slots used");
		await expect(tab.locator(".ir-stats")).toContainText("+1 pending → 3");
		await tab.getByRole("searchbox").blur();
		await expect(tab.getByRole("combobox", {name: "Instance"})).toHaveCount(0);
		await page.mouse.move(0, 0);
		await expect(page.getByRole("main")).toHaveScreenshot(`emojis-${width}.png`);
	});

	test(`Graphics thumbnails request only visible base icons at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const dialog = await openIcons(page, "graphics");
		await expect(dialog.locator(".ir-footer")).toContainText("Asset Library");
		const item = dialog.getByRole("checkbox", {name: "Iron plate"});
		const icon = dialog.locator("label").filter({hasText: "Iron plate"}).locator(".ir-sprite img");
		await expect(icon).toHaveAttribute("src", /^data:image\/png;base64,/);
		const seen = () => page.evaluate(() => window.thumbnails.flatMap(request => request.selection));
		expect((await seen()).length).toBeLessThan(32);
		await item.check();
		await expect(dialog.getByLabel("Item quality")).toHaveCount(0);
		expect((await seen()).some(ref => ref.quality)).toBe(false);
		expect(await page.evaluate(() => window.thumbnails.every(r => r.selection.length <= 16))).toBe(true);
		expect(await page.evaluate(() => window.thumbnails.every(r => r.packId === 7 && !("instanceId" in r))))
			.toBe(true);
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
		expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	});

	test(`sync starts only with the named action at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const dialog = await openIcons(page, "multiple-packs");
		await expect(dialog.getByRole("combobox", {name: "Instance"})).toHaveCount(0);
		await dialog.getByRole("checkbox", {name: "Iron plate"}).check();
		await dialog.getByRole("combobox", {name: "Artwork source"}).selectOption("12");
		await expect(dialog.getByText("Pack 12", {exact: true})).toBeVisible();
		await expect(dialog.getByRole("checkbox", {name: "Iron plate"})).not.toBeChecked();
		await dialog.getByRole("searchbox").fill("processing-unit");
		await expect(dialog.getByRole("checkbox", {name: "Processing unit"})).toBeVisible();
		await dialog.getByRole("searchbox").clear();
		await selectItems(dialog);
		await expect(dialog.getByText("2 selected")).toBeVisible();
		await expect(syncAction(dialog)).toHaveText("Add 2 app emojis");
		expect(await page.evaluate(() => window.applied ?? window.review)).toBeUndefined();
		expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
		await syncAction(dialog).click();
		await expect(dialog.getByText(/Created 2 emojis/)).toBeVisible();
		expect(await page.evaluate(() => window.applied)).toBe("review");
	});
}

test("a missing Graphics thumbnail uses a placeholder instead of unrelated artwork", async ({page}) => {
	const tab = await openIcons(page, "graphics");
	await tab.getByRole("searchbox").fill("sample-0");
	const row = tab.locator(".ir-list label").filter({hasText: "Sample 0"});
	await expect.poll(() => page.evaluate(() => window.thumbnails.flatMap(r => r.selection)
		.some(r => r.id === "sample-0"))).toBe(true);
	await expect(row.locator(".ir-placeholder")).toBeVisible();
	await expect(row.locator("img")).toHaveCount(0);
});

test("read-only operators can inspect icons without a sync action", async ({page}) => {
	const dialog = await openIcons(page, "reader");
	await expect(dialog.getByText("Read only")).toBeVisible();
	await expect(dialog.getByText("Select pilot")).toHaveCount(0);
	await expect(allMatches(dialog)).toHaveCount(0);
	await expect(syncAction(dialog)).toHaveCount(0);
	const list = dialog.getByRole("group", {name: "Factorio icons"});
	await expect(list).not.toContainText("Legendary");
	await expect(list).toContainText("Iron plate");
});

test("a hidden linked item does not check its unlinked entity", async ({page}) => {
	const tab = await openIcons(page, "partial-alias");
	await tab.getByRole("button", {name: "All", exact: true}).click();
	await tab.getByRole("checkbox", {name: "Iron plate", exact: true}).check();
	await tab.getByLabel("Filter icons").selectOption("entity");
	await tab.getByRole("searchbox").fill("placed plate");
	await expect(tab.getByRole("checkbox", {name: "Placed plate"})).not.toBeChecked();
	await expect(tab.getByRole("button", {name: /1 selected · 1 hidden/})).toBeVisible();
	await tab.getByRole("button", {name: /1 selected/}).click();
	await expect(tab.getByRole("checkbox", {name: "Iron plate", exact: true})).toBeChecked();
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
});

test("the list leaves matching objects to the background check, including in a batch", async ({page}) => {
	const tab = await openIcons(page, "partial-alias");
	await tab.getByRole("button", {name: "Available to add", exact: true}).click();
	await tab.getByRole("searchbox").fill("placed");
	await expect(tab.locator(".ir-list tbody tr")).toHaveCount(1);
	await expect(tab.getByRole("checkbox", {name: "Placed plate"})).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Add emoji for Placed pump"})).toBeVisible();
	await allMatches(tab).check();
	await expect(tab.getByRole("checkbox", {name: "Placed pump"})).toBeChecked();
	await expect(tab.getByText(/objects? to link/)).toHaveCount(0);
	await expect(tab.getByRole("button", {name: /^Remove/})).toHaveCount(0);
	await syncAction(tab).click();
	await expect.poll(() => page.evaluate(() => window.review)).toEqual([{category: "entity", id: "placed-pump"}]);
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
});

test("a pending match stays one row and offers neither a manual link nor a removal", async ({page}) => {
	const tab = await openIcons(page, "partial-alias");
	await tab.getByRole("button", {name: "All", exact: true}).click();
	await tab.getByRole("searchbox").fill("plate");
	await expect(tab.locator(".ir-list tbody tr")).toHaveCount(1);
	await expect(tab.locator(".ir-list")).toContainText(":iron_plate:");
	await tab.getByLabel("Filter icons").selectOption("entity");
	await tab.getByRole("searchbox").fill("placed");
	await expect(allMatches(tab)).toHaveAccessibleName(/1 of 2 selectable/);
	await allMatches(tab).check();
	await expect(tab.getByRole("checkbox", {name: "Placed pump"})).toBeChecked();
	await expect(tab.getByRole("checkbox", {name: "Placed plate"})).not.toBeChecked();
	await allMatches(tab).uncheck();
	await tab.getByRole("searchbox").fill("placed plate");
	await expect(tab.locator(".ir-list")).toContainText("Placed plate");
	await expect(tab.getByRole("checkbox", {name: "Placed plate"})).toBeDisabled();
	await expect(tab.getByRole("checkbox", {name: "1 match · No bulk actions"})).toBeDisabled();
	await expect(tab.getByRole("button", {name: /Remove from Discord for/})).toHaveCount(0);
	await expect(tab.getByRole("button", {name: /Link remaining|Add emoji for Placed plate/})).toHaveCount(0);
	await expect(tab.getByText("Object unlinked")).toHaveCount(0);
	expect(await page.evaluate(() => window.review ?? window.removedIcons)).toBeUndefined();
});

test("a long list shows its first rows, adds more on scrolling, and still searches and selects all", async ({page}) => {
	const tab = await openIcons(page, "many-emojis");
	const rows = tab.getByRole("table", {name: "Factorio emojis"}).locator("tbody tr");
	await expect(rows).toHaveCount(100);
	await tab.getByRole("searchbox").focus();
	await tab.getByRole("button", {name: /Show more/}).first().scrollIntoViewIfNeeded();
	await expect(rows).toHaveCount(200);
	await expect(tab.getByRole("searchbox")).toBeFocused();
	await tab.getByRole("searchbox").fill("sample 24");
	await expect(rows).toHaveCount(100);
	await tab.getByRole("searchbox").fill("sample 2499");
	await expect(rows).toHaveCount(1);
	await expect(tab.locator(".ir-list").getByRole("button", {name: /Show more/})).toHaveCount(0);
	await tab.getByRole("searchbox").fill("sample 24");
	await tab.getByRole("checkbox", {name: /Select all matching/}).check();
	await expect(tab).toContainText("111 selected");
});

test("a long list starts short again when the user comes back to it", async ({page}) => {
	const tab = await openIcons(page, "many-emojis");
	const rows = tab.getByRole("table", {name: "Factorio emojis"}).locator("tbody tr");
	await tab.getByRole("button", {name: /Show more/}).first().scrollIntoViewIfNeeded();
	await expect(rows).toHaveCount(200);
	await tab.getByRole("searchbox").fill("sample 2499");
	await expect(rows).toHaveCount(1);
	await tab.getByRole("searchbox").fill("");
	await expect(rows).toHaveCount(100);
});

for (const [list, row, key] of [[".ir-list", "tbody tr", "Enter"], [".ir-other-list", ".ir-line", "Space"]]) {
	test(`Show more with ${key} focuses the first new emoji in ${list}`, async ({page}) => {
		const tab = await openIcons(page, "many-emojis");
		const section = tab.locator(list);
		const rows = section.locator(row);
		const more = section.getByRole("button", {name: /Show more/});
		await expect(rows).toHaveCount(100);
		// Activate the button without scrolling it into the observer's automatic load range.
		await more.evaluate(button => button.focus({preventScroll: true}));
		await page.keyboard.press(key);
		await expect(rows).toHaveCount(200);
		const first = rows.nth(100).getByRole("checkbox");
		await expect(first).toBeFocused();
		await expect(first).not.toBeChecked();
		await page.keyboard.press("Tab");
		await expect(rows.nth(100).getByRole("button").first()).toBeFocused();
	});
}

test("Show more keeps focus clear of the sticky selection bar on a phone", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	const tab = await openIcons(page, "many-emojis");
	await tab.getByRole("searchbox").fill("sample 23");
	const rows = tab.locator(".ir-list tbody tr");
	await rows.first().getByRole("checkbox").check();
	await tab.locator(".ir-selection.ir-active button").first().focus();
	await page.keyboard.press("Shift+Tab");
	await expect(rows).toHaveCount(111);
	const first = rows.nth(100).getByRole("checkbox");
	await expect(first).toBeFocused();
	await expect(first).not.toBeChecked();
	await expect(first).toBeInViewport();
	expect(await first.evaluate(box => {
		const {x, y, width, height} = box.getBoundingClientRect();
		return document.elementFromPoint(x + width / 2, y + height / 2) === box;
	})).toBe(true);
});

test("loading the last emojis preserves focus when Show more disappears", async ({page}) => {
	const tab = await openIcons(page, "many-emojis");
	await tab.getByRole("searchbox").fill("sample 23");
	const list = tab.locator(".ir-list");
	const rows = list.locator("tbody tr");
	const more = list.getByRole("button", {name: /Show more/});
	await expect(rows).toHaveCount(100);
	await more.focus();
	await expect(rows).toHaveCount(111);
	await expect(more).toHaveCount(0);
	await expect(rows.nth(100).getByRole("checkbox")).toBeFocused();
});

test("Show more focuses the row itself for a read-only operator", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	const tab = await openIcons(page, "reader");
	const list = tab.locator(".ir-list");
	await list.getByRole("button", {name: /Show more/}).press("Enter");
	const first = list.locator("tbody tr").nth(100);
	await expect(first).toBeFocused();
	await expect(first).toBeInViewport();
	await expect(first.getByRole("checkbox")).toHaveCount(0);
});

test("the Tab key goes through the rows of a long list in order", async ({page}) => {
	const tab = await openIcons(page, "many-emojis");
	const rows = tab.getByRole("table", {name: "Factorio emojis"}).locator("tbody tr");
	await rows.last().getByRole("button").focus();
	await expect(rows).toHaveCount(200);
	await page.keyboard.press("Tab");
	await expect(rows.nth(100).getByRole("checkbox")).toBeFocused();
});

test("a long list of unlinked emojis still grows after another filter hid it", async ({page}) => {
	const tab = await openIcons(page, "many-emojis");
	const rows = tab.locator(".ir-other-list .ir-line");
	await expect(rows).toHaveCount(100);
	await tab.getByRole("button", {name: "Available to add"}).click();
	await expect(rows).toHaveCount(0);
	await tab.getByRole("button", {name: "All", exact: true}).click();
	await rows.last().scrollIntoViewIfNeeded();
	await expect(rows).toHaveCount(200);
});
