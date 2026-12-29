import {test, expect} from "@playwright/test";
import {openDashboard, chooseDestination} from "./helpers.js";

async function openGrid(page, outage = "synced") {
	await page.addInitScript(() => { window.gridFixture = true; });
	await openDashboard(page, outage);
	await page.getByRole("tab", {name: "Emojis"}).click();
	const tab = page.getByRole("tabpanel", {name: "Emojis"});
	await expect(tab.getByRole("group", {name: "Emoji categories"})).toBeVisible({timeout: 2000});
	return tab;
}

const tile = (tab, name) => tab.getByRole("button", {name: new RegExp(`^${name} · `)});

test("the first visit shows the grid frame while waiting for a confirmed inventory", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	await page.addInitScript(() => { window.gridFixture = true; window.holdInventory = true; });
	await openDashboard(page);
	expect(await page.evaluate(() => window.packReads)).toBeUndefined();
	await page.getByRole("tab", {name: "Emojis"}).click();
	const tab = page.getByRole("tabpanel", {name: "Emojis"});
	await page.waitForFunction(() => Boolean(window.releaseInventory));
	const status = tab.getByRole("status").filter({hasText: "Loading emojis"});
	await expect(status).toBeVisible();
	const frame = tab.locator(".eg-frame");
	await expect(frame).toBeVisible();
	const top = (await frame.boundingBox()).y;
	await expect(tab.locator(".eg-slot button")).toHaveCount(0);
	await expect(tab.getByRole("progressbar")).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Apply", exact: true})).toHaveCount(0);
	await page.evaluate(() => { window.holdInventory = false; window.releaseInventory(); });
	await expect(tile(tab, "Iron plate")).toHaveAttribute("data-state", "On Discord");
	await expect(status).toHaveCount(0);
	expect(Math.abs((await frame.boundingBox()).y - top)).toBeLessThan(2);
	expect(await page.evaluate(() => window.applied ?? window.review)).toBeUndefined();
});

test("a layout from an older inventory falls back to the list", async ({page}) => {
	await page.addInitScript(() => {
		window.gridFixture = true;
		window.gridRevision = "stale";
	});
	await openDashboard(page, "synced");
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(page.getByRole("table", {name: "Factorio emojis"})).toBeVisible();
	await expect(page.getByRole("group", {name: "Emoji categories"})).toHaveCount(0);
});

async function mouseDown(page, button) {
	await button.scrollIntoViewIfNeeded();
	const box = await button.boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
}

test("mouse down stages once, with keyboard and right-click handled separately", async ({page}) => {
	const tab = await openGrid(page);
	const plate = tile(tab, "Iron plate");
	await mouseDown(page, plate);
	await expect(plate).toHaveAttribute("data-state", "Removing", {timeout: 800});
	await page.mouse.up();
	await expect(plate).toHaveAttribute("data-state", "Removing");
	await plate.click({button: "right"});
	await expect(plate).toHaveAttribute("data-state", "Removing");
	await plate.press("Enter");
	await expect(plate).toHaveAttribute("data-state", "On Discord");
	await mouseDown(page, tile(tab, "Space"));
	await expect(tile(tab, "Nauvis")).toBeVisible({timeout: 800});
	await page.mouse.up();
	await mouseDown(page, tab.getByRole("button", {name: "Add all"}));
	await expect(tile(tab, "Nauvis")).toHaveAttribute("data-state", "Adding");
	await page.mouse.up();
	await mouseDown(page, tab.getByRole("button", {name: "Clear", exact: true}));
	await expect(tile(tab, "Nauvis")).toHaveAttribute("data-state", "Available");
	await page.mouse.up();
	expect(await page.evaluate(() => window.removedIcons ?? window.review)).toBeUndefined();
});

test("Remove all cancels green matches without touching selections in another category", async ({page}) => {
	const tab = await openGrid(page);
	await stageBoth(tab);
	const footer = tab.locator(".eg-bottom");
	await expect(footer).toContainText("2 selected", {timeout: 800});
	await expect(footer).toContainText("1 to add");
	await expect(footer).toContainText("1 to remove");
	const remove = footer.getByRole("button", {name: "Remove all"});
	await expect(remove).toBeEnabled();
	await remove.click();
	await expect(tile(tab, "Nauvis")).toHaveAttribute("data-state", "Available");
	await expect(remove).toBeDisabled();
	await expect(footer).toContainText("1 selected");
	await tile(tab, "Materials").click();
	await expect(tile(tab, "Iron plate")).toHaveAttribute("data-state", "Removing");
	await remove.click();
	await expect(footer).toContainText("2 to remove");
	await footer.getByRole("button", {name: "Clear", exact: true}).click();
	await expect(footer).not.toContainText("selected");
	expect(await page.evaluate(() => window.removedIcons ?? window.review)).toBeUndefined();
});

test("an empty app shows the pending additions once without repeating the total", async ({page}) => {
	const tab = await openGrid(page, "empty-app");
	const stats = tab.locator(".ir-stats");
	await expect(stats).toHaveText("0 of 2,000 slots used");
	await tab.getByRole("button", {name: "Add all"}).click();
	await expect(stats.locator("small")).toHaveText("+2 pending");
	await expect(stats.getByRole("progressbar")).toHaveAttribute("value", "0");
	await expect(stats.locator(".ir-pending")).toBeVisible();
	await tab.getByRole("button", {name: "Clear", exact: true}).click();
	await expect(stats).toHaveText("0 of 2,000 slots used");
});

test("a yellow delta previews both directions without changing the confirmed slot count", async ({page}) => {
	const tab = await openGrid(page);
	const meter = tab.getByRole("progressbar");
	const used = Number(await meter.getAttribute("value"));
	const stats = tab.locator(".ir-stats");
	const segment = stats.locator(".ir-pending");
	await expect(segment).toHaveCount(0);
	await tile(tab, "Space").click();
	await tile(tab, "Nauvis").click();
	await expect(meter).toHaveAttribute("value", String(used));
	await expect(stats).toContainText(`${used} of 2,000 slots used`);
	await expect(stats.locator("small")).toHaveText(`+1 pending → ${used + 1}`);
	await expect(segment).toBeVisible();
	expect((await segment.boundingBox()).width).toBeGreaterThanOrEqual(2);
	const yellow = "rgb(255, 218, 98)";
	await expect(stats.locator("small")).toHaveCSS("color", yellow);
	await expect(segment).toHaveCSS("background-color", yellow);
	await tile(tab, "Materials").click();
	await tile(tab, "Iron plate").click();
	await expect(segment).toHaveCount(0);
	await expect(tab.locator(".eg-bottom")).toContainText("2 selected");
	await tab.getByRole("button", {name: "Remove all"}).click();
	await expect(stats).toContainText(`−1 pending → ${used - 1}`);
	await expect(meter).toHaveAttribute("value", String(used));
	await expect(segment).toBeVisible();
	await tab.getByRole("button", {name: "Clear"}).click();
	await expect(segment).toHaveCount(0);
	await expect(stats).not.toContainText("pending");
	await expect(meter).toHaveAttribute("value", String(used));
	expect(await page.evaluate(() => window.removedIcons ?? window.addAttempts)).toBeUndefined();
});

test("a full server shows excess selections and blocks Apply before any writes", async ({page}) => {
	const tab = await openGrid(page);
	await page.evaluate(() => { window.fullServer = true; });
	await chooseDestination(page, "Solar");
	await tile(tab, "Space").click();
	await tile(tab, "Nauvis").click();
	await expect(tab.locator(".ir-stats")).toContainText("50 of 50 slots used");
	await expect(tab.locator(".ir-stats")).toContainText("+1");
	await expect(tab.locator(".ir-stats .ir-pending")).toHaveCount(0);
	await expect(tab.locator(".ir-stats")).toContainText("1 over");
	await expect(tab.locator(".eg-bottom").getByRole("alert")).toContainText("1 more slot", {timeout: 800});
	const apply = tab.getByRole("button", {name: "Apply", exact: true});
	await expect(apply).toBeDisabled();
	await tile(tab, "Materials").click();
	await tile(tab, "Iron plate").click();
	await expect(tab.locator(".ir-stats")).toContainText("50 of 50 slots used");
	await expect(tab.locator(".ir-stats")).not.toContainText("1 over");
	await expect(apply).toBeDisabled();
	await expect(tab.getByText(/Apply removals separately/)).toBeVisible();
});

test("a destination switch keeps the grid mounted but clears stale statuses and drafts", async ({page}) => {
	const tab = await openGrid(page);
	await tile(tab, "Space").click();
	const planet = tile(tab, "Nauvis");
	await planet.click();
	const button = await planet.elementHandle();
	await page.evaluate(() => { window.holdInventory = true; });
	await chooseDestination(page, "Solar");
	await page.waitForFunction(() => Boolean(window.releaseInventory));
	expect(await button.evaluate(node => node.isConnected)).toBe(true);
	await expect(planet).toBeDisabled();
	await expect(planet).toHaveAttribute("data-state", "Loading");
	await expect(tab.getByRole("progressbar")).toHaveCount(0);
	await page.evaluate(() => { window.holdInventory = false; window.releaseInventory(); });
	await expect(planet).toBeEnabled();
	await expect(planet).toHaveAttribute("aria-pressed", "false");
	await expect(tab.getByRole("button", {name: "Apply", exact: true})).toBeDisabled();
	await tab.getByRole("button", {name: "Refresh"}).click();
	await expect(planet).toBeEnabled();
	expect(await button.evaluate(node => node.isConnected)).toBe(true);
});

for (const width of [1040, 390]) {
	test(`keyboard users can stop a removal batch in one Tab at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 840});
		const tab = await openGrid(page);
		const footer = tab.locator(".eg-bottom");
		const stats = tab.locator(".ir-stats");
		await page.evaluate(() => { window.holdRemoval = true; });
		await footer.getByRole("button", {name: "Remove all"}).click();
		await footer.getByRole("button", {name: "Apply", exact: true}).press("Enter");
		const stop = footer.getByRole("button", {name: "Stop after current emoji"});
		await expect(stop).toBeVisible();
		await page.keyboard.press("Tab");
		await expect(stop).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(stats).toContainText("−1 pending → 3");
		await page.evaluate(() => window.finishAppRemove());
		await expect(footer).toContainText("Stopped. Removed 1 of 2");
		await expect(stats).toHaveText("3 of 2,000 slots used");
		expect(await page.evaluate(() => window.removedIcons.length)).toBe(1);
	});

	test(`fixed inventory slots preserve position, search and drafts at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 940});
		const tab = await openGrid(page);
		const apply = tab.getByRole("button", {name: "Apply", exact: true});
		const top = async locator => (await locator.boundingBox()).y;
		const start = await top(apply);
		const plate = tile(tab, "Iron plate");
		const unit = tile(tab, "Processing unit");
		expect(await top(plate)).toBeLessThan(await top(unit));
		const position = await unit.boundingBox();
		await unit.press("Space");
		await expect(unit).toHaveAttribute("aria-pressed", "true");
		const search = tab.getByRole("searchbox");
		await search.fill("processing_unit");
		await expect(plate).toHaveCount(0);
		expect(await unit.boundingBox()).toEqual(position);
		await search.fill("nothing like this");
		await expect(tab.getByText("No matching emojis")).toBeVisible();
		expect(await top(apply)).toBe(start);
		await search.fill("");
		await tile(tab, "Space").click();
		await tab.getByRole("button", {name: "Add all", exact: true}).click();
		await expect(tile(tab, "Nauvis")).toHaveAttribute("aria-pressed", "true");
		expect(await top(apply)).toBe(start);
		await tab.getByRole("button", {name: "Clear", exact: true}).click();
		await expect(apply).toBeDisabled();
		await tile(tab, "Materials").click();
		await expect(unit).toHaveAttribute("aria-pressed", "false");
		expect(await page.evaluate(() => window.removedIcons ?? window.review)).toBeUndefined();
	});
}

test("grid respects removal access and clears drafts on destination changes", async ({page}) => {
	const tab = await openGrid(page, "no-app-remove");
	await expect(tile(tab, "Iron plate")).toBeDisabled();
	await expect(tab.getByRole("button", {name: "Remove all"})).toHaveCount(0);
	await tile(tab, "Space").click();
	await tile(tab, "Nauvis").click();
	await chooseDestination(page, "Solar");
	await expect(tab.getByRole("button", {name: "Apply", exact: true})).toBeDisabled();
	expect(await page.evaluate(() => window.removedIcons ?? window.review)).toBeUndefined();
});

async function stageBoth(tab) {
	await tile(tab, "Iron plate").click();
	await expect(tab.locator(".eg-bottom")).toContainText(/[1-9] to remove/);
	await expect(tab.getByText(/permanently deletes/)).toHaveCount(0);
	await tile(tab, "Space").click();
	await tile(tab, "Nauvis").click();
}

test("a failed inventory read keeps shared tiles together and searchable through recovery", async ({page}) => {
	const tab = await openGrid(page, "partial-alias");
	const refresh = tab.getByRole("button", {name: "Refresh"});
	const slots = tab.locator(".eg-slot button");
	await expect(slots).toHaveCount(2);
	await page.evaluate(() => { window.inventoryOffline = true; });
	await refresh.click();
	await expect(tab.getByText("Read only", {exact: true})).toBeVisible();
	await expect(slots).toHaveCount(2);
	const search = tab.getByRole("searchbox");
	for (const query of ["iron plate", "placed plate"]) {
		await search.fill(query);
		await expect(slots).toHaveCount(1);
		await expect(slots).toHaveAccessibleName("Iron plate · Unknown");
		await expect(slots).toBeDisabled();
	}
	await search.clear();
	await page.evaluate(() => { window.inventoryOffline = false; });
	await refresh.click();
	await expect(tile(tab, "Iron plate")).toHaveAttribute("data-state", "On Discord");
	await expect(tile(tab, "Iron plate")).toBeEnabled();
	await expect(slots).toHaveCount(2);
	expect(await page.evaluate(() => window.review ?? window.removedIcons)).toBeUndefined();
});

test("grid search for an unlinked alias cannot remove the installed emoji", async ({page}) => {
	const tab = await openGrid(page, "partial-alias");
	const search = tab.getByRole("searchbox");
	await search.fill("Placed plate");
	await expect(tab.getByRole("button", {name: "Remove all"})).toBeDisabled();
	await expect(tile(tab, "Iron plate")).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Apply", exact: true})).toBeDisabled();
	await search.fill("Iron plate");
	await tab.getByRole("button", {name: "Remove all"}).click();
	await expect(tile(tab, "Iron plate")).toHaveAttribute("data-state", "Removing");
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
});

test("changed artwork matching an installed emoji still needs approval in both views", async ({page}) => {
	await page.addInitScript(() => { window.placedPlateChanged = true; });
	const tab = await openGrid(page, "partial-alias");
	await tab.getByRole("button", {name: "List and unlinked emojis"}).click();
	await tab.getByRole("button", {name: "Available to add"}).click();
	await expect(tab.getByRole("button", {name: "Add emoji for Placed plate"})).toBeEnabled();
	await tab.getByRole("button", {name: "Emoji grid"}).click();
	const changed = tile(tab, "Placed plate");
	await expect(changed).toHaveAttribute("data-state", "Changed");
	await changed.press("Space");
	await expect(changed).toHaveAttribute("data-state", "Adding");
	await expect(tile(tab, "Iron plate")).toHaveAttribute("data-state", "On Discord");
	expect(await page.evaluate(() => window.review ?? window.removedIcons)).toBeUndefined();
	await tab.getByRole("button", {name: "Apply", exact: true}).click();
	await expect.poll(() => page.evaluate(() => window.review)).toEqual([{category: "entity", id: "placed-plate"}]);
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
});

test("grid refresh retries missing thumbnails on the same revision", async ({page}) => {
	await page.addInitScript(() => { window.missingGridThumbnails = true; });
	const tab = await openGrid(page);
	await expect(tile(tab, "Processing unit").locator("img")).toBeVisible();
	await expect(tile(tab, "Iron plate").locator(".ir-placeholder")).toBeVisible();
	await expect(tab.getByRole("alert")).toHaveCount(0);
	await page.evaluate(() => { window.missingGridThumbnails = false; });
	await tab.getByRole("button", {name: "Refresh"}).click();
	await expect(tile(tab, "Iron plate").locator("img")).toBeVisible();
	const reads = await page.evaluate(() => window.thumbnails.flatMap(batch => batch.selection.map(row => row.id)));
	expect(reads.filter(id => id === "iron-plate")).toHaveLength(2);
	expect(reads.filter(id => id === "processing-unit")).toHaveLength(1);
});

test("mixed planning does not offer a nonfunctional removal stop", async ({page}) => {
	const tab = await openGrid(page, "delayed");
	await stageBoth(tab);
	await tab.getByRole("button", {name: "Apply", exact: true}).click();
	await expect.poll(() => page.evaluate(() => Boolean(window.finishPlan))).toBe(true);
	await expect(tab.locator(".eg-bottom")).toContainText("Preparing changes…");
	await expect(tab.getByRole("button", {name: /Stop after current emoji/})).toHaveCount(0);
	await page.evaluate(() => window.finishPlan());
	await expect(tab).toContainText("Added 1 · Removed 1");
});

test("an upload shows progress and then a single confirmation beside Apply", async ({page}) => {
	const tab = await openGrid(page, "progress");
	const footer = tab.locator(".eg-bottom");
	const apply = footer.getByRole("button", {name: "Apply", exact: true});
	await tile(tab, "Space").click();
	await tile(tab, "Nauvis").press("Space");
	await apply.press("Enter");
	await expect(footer.getByRole("progressbar", {name: "Upload progress"})).toHaveAttribute("value", "1");
	await expect(tab.locator(".ir-stats")).toContainText("5 of 2,000 slots used");
	await expect(footer.getByRole("button", {name: "Stop after current icon"})).toBeVisible();
	await page.evaluate(() => { window.job.state = "complete"; });
	await page.clock.fastForward(1000);
	await expect(footer.getByRole("status")).toContainText("Created 1 emoji");
	await expect(apply).toBeDisabled();
	await expect(tab.getByText(/Created 1 emoji/)).toHaveCount(1);
	// A job receipt cannot substitute for a fresh inventory, which still has four slots in this fixture.
	await expect(tab.locator(".ir-stats")).toHaveText("4 of 2,000 slots used");
	await tile(tab, "Nauvis").press("Space");
	await expect(tab).not.toContainText("Created 1 emoji");
	expect(await page.evaluate(() => window.addAttempts)).toBe(1);
});

test("removal rolls pending slots into confirmed usage one response at a time", async ({page}) => {
	const tab = await openGrid(page);
	const stats = tab.locator(".ir-stats");
	const footer = tab.locator(".eg-bottom");
	await page.evaluate(() => { window.holdRemoval = true; });
	await footer.getByText("Remove all").click();
	await expect(stats).toContainText("−2 pending → 2");
	await footer.getByRole("button", {name: "Apply", exact: true}).click();
	const progress = footer.getByRole("progressbar", {name: "Removal progress"});
	await expect(progress).toHaveAttribute("value", "0");
	await expect(stats).toContainText("4 of 2,000");
	await page.evaluate(() => window.finishAppRemove());
	await expect(progress).toHaveAttribute("value", "1");
	await expect(stats).toContainText("3 of 2,000");
	await expect(stats).toContainText("−1 pending → 2");
	await page.evaluate(() => window.finishAppRemove());
	await expect(footer).toContainText("Removed 2");
	await expect(footer).not.toContainText("Added 0");
	await expect(stats).toHaveText("2 of 2,000 slots used");
	await expect(footer.getByRole("button", {name: "Apply", exact: true})).toBeDisabled();
	await expect(footer.getByRole("progressbar")).toHaveCount(0);
	expect(await page.evaluate(() => window.removedIcons.length)).toBe(2);
});

test("a lost removal reply shows the uncertainty beside Apply without a retry", async ({page}) => {
	const tab = await openGrid(page, "lost-app-remove");
	const footer = tab.locator(".eg-bottom");
	await tile(tab, "Iron plate").click();
	await footer.getByRole("button", {name: "Apply", exact: true}).click();
	await expect(footer).toContainText("Couldn’t confirm removal. 0 confirmed.");
	await expect(footer).not.toContainText("Removed 1");
	await expect(tile(tab, "Iron plate")).toHaveAttribute("data-state", "Available");
	expect(await page.evaluate(() => window.removedIcons.length)).toBe(1);
});

test("a mixed batch keeps progress, Stop and the partial result in the grid toolbar", async ({page}) => {
	const tab = await openGrid(page, "progress");
	const footer = tab.locator(".eg-bottom");
	await page.evaluate(() => { window.holdRemoval = true; });
	await tile(tab, "Processing unit").click();
	await stageBoth(tab);
	await tab.getByRole("button", {name: "Apply", exact: true}).click();
	await expect(footer.getByRole("button", {name: "Stop after current icon"})).toBeVisible();
	await expect(footer.getByRole("progressbar", {name: "Upload progress"})).toBeVisible();
	await expect(footer.getByRole("button", {name: "Apply"})).toHaveCount(0);
	await expect(tab.getByText(/permanently deletes/)).toHaveCount(0);
	await page.evaluate(() => { window.job.state = "complete"; });
	await page.clock.fastForward(1000);
	await expect.poll(() => page.evaluate(() => Boolean(window.finishAppRemove))).toBe(true);
	await expect(footer.getByRole("progressbar", {name: "Removal progress"})).toHaveAttribute("value", "0");
	await expect(tab.locator(".ir-stats")).toContainText("5 of 2,000");
	await expect(tab.locator(".ir-stats")).toContainText("−2 pending → 3");
	await expect(footer.getByText("Remove all")).toHaveCount(0);
	await footer.getByRole("button", {name: "Stop after current emoji"}).click();
	await expect(footer.getByRole("button", {name: "Stopping…"})).toBeDisabled();
	await expect(tab.locator(".ir-stats")).toContainText("−1 pending → 4");
	await page.evaluate(() => window.finishAppRemove());
	await expect(footer).toContainText("Stopped. Removed 1 of 2");
	await expect(footer).toContainText("Added 1");
	await expect(footer.getByRole("button", {name: "Apply", exact: true})).toBeDisabled();
	expect(await page.evaluate(() => window.removedIcons.map(entry => entry.ref.id))).toEqual(["iron-plate"]);
});

test("one Apply uploads then removes only the marked emoji", async ({page}) => {
	const tab = await openGrid(page);
	await stageBoth(tab);
	expect(await page.evaluate(() => window.review ?? window.removedIcons)).toBeUndefined();
	await tab.getByRole("button", {name: "Apply", exact: true}).click();
	await expect.poll(() => page.evaluate(() => window.removedIcons?.length)).toBe(1);
	expect(await page.evaluate(() => window.removedIcons[0].ref.id)).toBe("iron-plate");
	expect(await page.evaluate(() => window.review.map(entry => entry.id))).toEqual(["nauvis"]);
	await expect(tile(tab, "Nauvis")).toHaveAttribute("data-state", "On Discord");
	await expect(tab.locator(".eg-bottom")).toContainText("Added 1 · Removed 1");
	await tile(tab, "Materials").click();
	await expect(tile(tab, "Iron plate")).toHaveAttribute("data-state", "Available");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await tile(tab, "Iron plate").click();
	await expect(tab).not.toContainText("Added 1 · Removed 1");
	await expect(tab.locator(".eg-bottom")).toContainText("1 to add");
});

for (const outage of ["lost-add-reply", "stale", "progress"]) {
	test(`mixed Apply stops before removal for ${outage}`, async ({page}) => {
		const tab = await openGrid(page, outage);
		await stageBoth(tab);
		await tab.getByRole("button", {name: "Apply", exact: true}).click();
		if (outage === "progress") {
			await tab.getByRole("button", {name: "Stop after current icon"}).click();
			await page.clock.fastForward(1000);
		}
		await expect(tab.getByRole("button", {name: "Apply", exact: true})).toBeVisible();
		if (outage !== "stale") {
			const toolbar = tab.locator(".eg-bottom");
			await expect(toolbar).toContainText("No removals were started.");
			await expect(toolbar.locator("[data-confirmed=true]")).toHaveCount(0);
		}
		expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
		expect(await page.evaluate(() => window.addAttempts ?? 0)).toBe(outage === "stale" ? 0 : 1);
	});
}

test("read-only users can search and browse without staging changes", async ({page}) => {
	const tab = await openGrid(page, "reader");
	await tab.getByRole("searchbox").fill("Nauvis");
	await expect(tile(tab, "Nauvis")).toBeDisabled();
	await expect(tab.getByRole("button", {name: "Apply", exact: true})).toHaveCount(0);
});

test("revoking removal permission cancels the marked removal before Apply", async ({page}) => {
	const tab = await openGrid(page, "remove-revoked");
	await stageBoth(tab);
	await page.evaluate(() => window.dispatchEvent(new CustomEvent("remove-access", {detail: false})));
	await expect(tab.locator(".eg-bottom")).toContainText("0 to remove");
	await tab.getByRole("button", {name: "Apply", exact: true}).click();
	await expect.poll(() => page.evaluate(() => window.addAttempts)).toBe(1);
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
});

test("grid removal targets only the selected server and does not repeat on refresh", async ({page}) => {
	const tab = await openGrid(page);
	await chooseDestination(page, "Solar");
	await tile(tab, "Iron plate").click();
	await tab.getByRole("button", {name: "Apply", exact: true}).click();
	await expect(tile(tab, "Iron plate")).toHaveAttribute("data-state", "Available");
	await chooseDestination(page, "FactoBot");
	await expect(tile(tab, "Iron plate")).toHaveAttribute("data-state", "On Discord");
	expect(await page.evaluate(() => window.removedIcons.map(entry => entry.serverId))).toEqual(["100000000000000001"]);
});
