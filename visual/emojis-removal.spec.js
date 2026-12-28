import {test, expect} from "@playwright/test";
import {allMatches, openIcons, syncAction, chooseDestination} from "./helpers.js";

for (const width of [1040, 390]) {
	test(`emoji removal has a visible button and trash icon at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 900});
		const tab = await openIcons(page, "synced");
		const remove = tab.getByRole("button", {name: "Remove from Discord for Iron plate"});
		await expect(remove).toBeVisible();
		await expect(remove).not.toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
		await expect(remove).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
		await expect(remove.locator(".anticon-delete[aria-hidden=true]")).toBeVisible();
		await expect(remove).toHaveCSS("white-space", "nowrap");
		expect(await remove.evaluate(button => button.scrollWidth <= button.clientWidth)).toBe(true);
		await tab.getByRole("button", {name: "On Discord"}).click();
		const first = tab.locator(".ir-list tbody tr").first();
		const top = await first.evaluate(row => row.getBoundingClientRect().top);
		await first.locator("code").click();
		await expect(tab.getByText("1 selected", {exact: true})).toBeVisible();
		await expect(tab.locator(".ir-selection").first()).toHaveCSS("position", "sticky");
		expect(await first.evaluate(row => row.getBoundingClientRect().top)).toBe(top);
		await allMatches(tab).check();
		await expect(tab.getByText("2 selected", {exact: true})).toBeVisible();
		await expect(tab.locator(".ir-selection").first()).toContainText("2 slots freed");
		await tab.getByRole("button", {name: "Clear selection"}).click();
		expect(await page.evaluate(() => window.removedIcons ?? window.review)).toBeUndefined();
	});
}

test("remove one app emoji only after confirmation and refresh the remaining slots", async ({page}) => {
	const tab = await openIcons(page, "synced");
	const remove = tab.getByRole("button", {name: "Remove from Discord for Iron plate"});
	await expect(remove).toBeVisible({timeout: 2000});
	await remove.click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText(":iron_plate:");
	await expect(dialog).toContainText("FactoBot");
	await expect(dialog).toContainText("permanently deletes this emoji from the Discord app");
	await expect(dialog).toContainText("frees 1 app emoji slot");
	await expect(dialog).toContainText("The Factorio artwork stays in the mod pack.");
	await expect(dialog).toContainText("3 entries across 2 mod packs");
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
	await tab.getByRole("searchbox").fill("iron");
	await remove.click();
	await dialog.getByRole("button", {name: "Remove emoji"}).click();
	await expect(tab.getByRole("button", {name: "Add emoji for Iron plate"})).toBeVisible();
	await expect(tab.getByRole("searchbox")).toHaveValue("iron");
	await expect(tab.locator(".ir-stats")).toContainText("3 of 2,000 slots used");
	await tab.getByRole("searchbox").fill("");
	await expect(tab.getByText(":processing_unit:")).toBeVisible();
	expect(await page.evaluate(() => window.removedIcons)).toEqual([
		expect.objectContaining({oldName: "iron_plate", ref: {id: "iron-plate", category: "item"}}),
	]);
	await chooseDestination(page, "Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await expect(tab.getByRole("button", {name: /Remove from Discord for/})).toHaveCount(2);
});

test("list slot preview does not combine separate add and remove actions", async ({page}) => {
	const tab = await openIcons(page, "old-artwork");
	await tab.getByRole("button", {name: "All", exact: true}).click();
	const meter = tab.getByRole("progressbar");
	const used = Number(await meter.getAttribute("value"));
	await tab.getByRole("checkbox", {name: "Iron plate"}).check();
	await expect(tab.locator(".ir-stats")).toContainText(`+1 pending → ${used + 1}`);
	await expect(meter).toHaveAttribute("value", String(used));
	await tab.getByRole("checkbox", {name: "Copper plate"}).check();
	await expect(tab.locator(".ir-selection").first()).toContainText("1 slot freed");
	await expect(tab.locator(".ir-selection").first()).toContainText("2 slots needed");
	await expect(meter).toHaveAttribute("value", String(used));
	await expect(tab.locator(".ir-stats")).not.toContainText("pending");
});

test("changed and unused entries can free the slot of their old emoji", async ({page}) => {
	const tab = await openIcons(page, "old-artwork");
	await tab.getByRole("button", {name: "On Discord"}).click();
	await expect(tab.getByRole("button", {name: /Remove from Discord for/})).toHaveCount(3);
	await expect(tab.getByRole("button", {name: "Add emoji for Copper plate"})).toBeVisible();
	await allMatches(tab).check();
	await tab.getByRole("button", {name: "Remove 2 app emojis"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText(":copper_plate:");
	await expect(dialog).toContainText(":removed:");
	await dialog.getByRole("button", {name: "Remove 2 emojis"}).click();
	await expect(tab).toContainText("Removed 2 of 2 emojis");
	expect(await page.evaluate(() => window.removedIcons.map(entry => entry.oldName)))
		.toEqual(["copper_plate", "removed"]);
	await tab.getByRole("button", {name: "All", exact: true}).click();
	await expect(tab.getByRole("button", {name: "Add emoji for Wire"})).toBeVisible();
	await expect(tab.getByRole("button", {name: /Remove from Discord for/})).toHaveCount(0);
	await expect(tab.getByRole("checkbox", {checked: true})).toHaveCount(0);
});

test("removing an old emoji names its own entry and the entries still using it", async ({page}) => {
	const tab = await openIcons(page, "old-shared-artwork");
	await tab.getByRole("searchbox").fill("copper plate");
	await tab.getByRole("button", {name: "Remove from Discord for Copper plate"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText(":copper_plate:");
	await expect(dialog.locator(".ir-linked")).toContainText("Copper cable");
	await expect(dialog.locator(".ir-linked")).toContainText("Copper plate");
	await expect(dialog.locator(".ir-linked")).not.toContainText("Wire");
	await dialog.getByRole("button", {name: "Cancel"}).click();
	// Wire has the same new image but holds a different emoji. Lamp has the image and no emoji.
	await tab.getByRole("searchbox").fill("wire");
	await tab.getByRole("button", {name: "Remove from Discord for Wire"}).click();
	await expect(dialog).toContainText(":wire:");
	await expect(dialog.locator(".ir-linked li")).toHaveCount(1);
	await expect(dialog.locator(".ir-linked")).toContainText("Wire");
	await dialog.getByRole("button", {name: "Cancel"}).click();
	await tab.getByRole("searchbox").fill("lamp");
	await expect(tab.getByRole("button", {name: "Add emoji for Lamp"})).toBeVisible();
	await expect(tab.getByRole("button", {name: /Remove from Discord for/})).toHaveCount(0);
	await tab.getByRole("searchbox").fill("");
	for (const name of ["Copper plate", "Wire", "Lamp"]) { await tab.getByLabel(name, {exact: true}).check(); }
	await expect(tab).toContainText("1,997 slots free after adding");
	await expect(syncAction(tab)).toHaveText("Add 1 app emoji");
	await tab.getByRole("button", {name: "Clear selection"}).click();
	await tab.getByRole("button", {name: "Add emoji for Lamp"}).click();
	await expect.poll(() => page.evaluate(() => window.review?.map(row => row.id).sort()))
		.toEqual(["copper-plate", "lamp", "wire"]);
});

for (const type of ["app", "server"]) {
	test(`bulk removal confirms only selected ${type} slots and keeps additions`, async ({page}) => {
		await page.setViewportSize({width: type === "app" ? 1040 : 390, height: 850});
		const tab = await openIcons(page, "synced");
		if (type === "server") {
			await chooseDestination(page, "Solar");
			await expect(tab.locator(".ir-footer")).toContainText("Solar");
		}
		await tab.getByRole("button", {name: "On Discord"}).click();
		await allMatches(tab).check();
		await tab.getByRole("button", {name: "All", exact: true}).click();
		await tab.getByLabel("Nauvis", {exact: true}).check();
		await expect(syncAction(tab)).toHaveText(`Add 1 ${type} emoji`);
		const action = tab.getByRole("button", {name: `Remove 2 ${type} emojis`});
		await expect(action).toBeVisible({timeout: 1500});
		await action.click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText(type === "server" ? "Solar" : "FactoBot");
		await expect(dialog).toContainText(`2 ${type} emoji slots`);
		await expect(dialog).toContainText(":iron_plate:");
		await expect(dialog).toContainText(":processing_unit:");
		await expect(dialog.getByRole("button", {name: "Cancel"})).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
		await action.click();
		await dialog.getByRole("button", {name: "Remove 2 emojis"}).click();
		await expect(tab.getByText("1 selected", {exact: true})).toBeVisible();
		await expect(tab.getByLabel("Nauvis", {exact: true})).toBeChecked();
		expect(await page.evaluate(() => window.removedIcons.map(r => r.serverId ?? "app")))
			.toEqual(Array(2).fill(type === "server" ? "100000000000000001" : "app"));
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
		expect(await tab.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	});
}

test("bulk add keeps existing emojis selected without deleting them", async ({page}) => {
	const tab = await openIcons(page, "synced");
	await allMatches(tab).check();
	await tab.getByRole("button", {name: "Add 1 app emoji"}).click();
	await expect(tab.getByText(":nauvis:")).toBeVisible();
	await expect(tab.getByRole("button", {name: "Remove 2 app emojis"})).toBeVisible({timeout: 1500});
	await expect(tab.getByLabel("Nauvis", {exact: true})).not.toBeChecked();
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
});

test("two aliases share one row and remove one slot and keep other icons", async ({page}) => {
	const tab = await openIcons(page, "aliases");
	await tab.getByRole("searchbox").fill("plate");
	await allMatches(tab).check();
	await expect(tab.getByText("1 selected", {exact: true})).toBeVisible();
	await tab.getByRole("button", {name: "Remove 1 app emoji"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog.locator(".ir-removal-list > li")).toHaveCount(1);
	await expect(dialog.locator(".ir-linked li")).toHaveCount(2);
	await expect(dialog).toContainText("3 entries across 2 mod packs");
	await dialog.getByRole("button", {name: "Remove emoji"}).click();
	await expect(tab.getByRole("button", {name: "Clear selection"})).toHaveCount(0);
	expect(await page.evaluate(() => window.removedIcons)).toHaveLength(1);
});

for (const mode of ["lost-app-remove", "slow-app-remove"]) {
	test(`bulk removal stops after the first request on ${mode}`, async ({page}) => {
		const tab = await openIcons(page, mode);
		await tab.getByRole("button", {name: "On Discord"}).click();
		await allMatches(tab).check();
		await tab.getByRole("button", {name: "Remove 2 app emojis"}).click();
		const dialog = page.getByRole("dialog");
		await dialog.getByRole("button", {name: "Remove 2 emojis"}).click();
		if (mode === "slow-app-remove") {
			await dialog.getByRole("button", {name: "Stop after current emoji"}).click();
			await page.evaluate(() => window.finishAppRemove());
			await expect(tab).toContainText("Stopped. Removed 1 of 2");
		} else {
			await expect(tab).toContainText("Couldn’t confirm removal");
		}
		await expect(tab.getByText(":processing_unit:")).toBeVisible();
		expect(await page.evaluate(() => window.removedIcons)).toHaveLength(1);
	});
}

test("server removal requires separate permission even for app managers", async ({page}) => {
	const tab = await openIcons(page, "no-server-remove");
	await expect(tab.getByRole("button", {name: "Remove from Discord for Iron plate"})).toBeVisible();
	await chooseDestination(page, "Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await expect(tab.getByLabel("Iron plate", {exact: true})).toBeDisabled();
	await expect(allMatches(tab)).toHaveAccessibleName(/1 of 3 selectable/);
	await allMatches(tab).check();
	await expect(tab.getByText("1 selected", {exact: true})).toBeVisible();
	await expect(tab.getByLabel("Iron plate", {exact: true})).not.toBeChecked();
	await expect(tab.getByRole("button", {name: /Remove from Discord for|Remove \d+ server/})).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Remove from Discord: wink"})).toBeVisible();
	await expect(syncAction(tab)).toHaveText("Add 1 server emoji");
});

test("a lost app removal reply refreshes the inventory without repeating the delete", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	const tab = await openIcons(page, "lost-app-remove");
	await tab.getByRole("checkbox", {name: "Nauvis", exact: true}).check();
	await tab.getByRole("button", {name: "Remove from Discord for Iron plate"}).click();
	await expect(page.getByRole("dialog")).toContainText("Older messages");
	await expect(page.getByRole("dialog").getByRole("button", {name: "Cancel"})).toBeFocused();
	await page.getByRole("dialog").getByRole("button", {name: "Remove emoji"}).click();
	await expect(tab).toContainText("Couldn’t confirm removal");
	await expect(tab.getByRole("button", {name: "Add emoji for Iron plate"})).toBeVisible();
	await expect(tab.getByRole("checkbox", {name: "Nauvis", exact: true})).toBeChecked();
	expect(await page.evaluate(() => window.removedIcons)).toHaveLength(1);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("a delayed app removal refreshes the inventory while Settings is open", async ({page}) => {
	const tab = await openIcons(page, "slow-app-remove");
	await tab.getByRole("button", {name: "Remove from Discord for Iron plate"}).click();
	await page.getByRole("dialog").getByRole("button", {name: "Remove emoji"}).click();
	await page.waitForFunction(() => Boolean(window.finishAppRemove));
	await expect(tab.locator(".ir-stats")).toContainText("−1 pending → 3");
	await page.goBack();
	await expect(page.getByRole("tab", {name: "Settings"})).toHaveAttribute("aria-selected", "true");
	await page.evaluate(() => window.finishAppRemove());
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(tab.getByRole("button", {name: "Add emoji for Iron plate"})).toBeVisible({timeout: 1500});
	await expect(tab.locator(".ir-stats")).toContainText("3 of 2,000 slots used");
	expect(await page.evaluate(() => window.removedIcons)).toHaveLength(1);
});

test("losing removal access clears only removal selections, including hidden rows", async ({page}) => {
	const tab = await openIcons(page, "remove-revoked");
	await allMatches(tab).check();
	await expect(tab.getByText("3 selected", {exact: true})).toBeVisible();
	await page.getByRole("tab", {name: "Settings"}).click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(tab.getByText("3 selected", {exact: true})).toBeVisible();
	await tab.getByRole("searchbox").fill("Nauvis");
	const access = enabled => page.evaluate(detail => {
		window.dispatchEvent(new CustomEvent("remove-access", {detail}));
	}, enabled);
	await access(false);
	await expect(tab.getByText("1 selected", {exact: true})).toBeVisible();
	await expect(syncAction(tab)).toHaveText("Add 1 app emoji");
	await tab.getByRole("searchbox").clear();
	const plate = tab.getByLabel("Iron plate", {exact: true});
	await expect(plate).toBeDisabled();
	await access(true);
	await expect(plate).toBeEnabled();
	await expect(plate).not.toBeChecked();
	await expect(tab.getByLabel("Nauvis", {exact: true})).toBeChecked();
	expect(await page.evaluate(() => window.removedIcons ?? window.review)).toBeUndefined();
});

test("app removal requires its own permission", async ({page}) => {
	const tab = await openIcons(page, "no-app-remove");
	await expect(tab.getByText(":iron_plate:")).toBeVisible();
	await expect(tab.getByRole("button", {name: /Remove from Discord for/})).toHaveCount(0);
	await tab.getByRole("button", {name: "On Discord"}).click();
	await expect(tab.getByLabel("Iron plate", {exact: true})).toBeDisabled();
	await expect(tab.getByRole("checkbox", {name: "2 matches · No bulk actions"})).toBeDisabled();
	await tab.getByText(":iron_plate:").click();
	await expect(tab.getByRole("button", {name: "Clear selection"})).toHaveCount(0);
	await tab.getByRole("button", {name: "All", exact: true}).click();
	await allMatches(tab).press("Space");
	await expect(tab.getByLabel("Nauvis", {exact: true})).toBeChecked();
	await expect(tab.getByLabel("Iron plate", {exact: true})).not.toBeChecked();
	await expect(syncAction(tab)).toHaveText("Add 1 app emoji");
	expect(await page.evaluate(() => window.removedIcons ?? window.review)).toBeUndefined();
	await tab.getByLabel("Filter icons").selectOption("other");
	await expect(tab.getByRole("button", {name: "Remove from Discord: waving"})).toBeVisible();
});
