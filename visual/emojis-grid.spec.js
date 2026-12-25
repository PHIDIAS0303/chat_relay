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

for (const width of [1040, 390]) {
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
	await expect(tab.getByText(/permanently deletes/)).toBeVisible();
	await tile(tab, "Space").click();
	await tile(tab, "Nauvis").click();
}

test("one Apply uploads then removes only the marked emoji", async ({page}) => {
	const tab = await openGrid(page);
	await stageBoth(tab);
	expect(await page.evaluate(() => window.review ?? window.removedIcons)).toBeUndefined();
	await tab.getByRole("button", {name: "Apply", exact: true}).click();
	await expect.poll(() => page.evaluate(() => window.removedIcons?.length)).toBe(1);
	expect(await page.evaluate(() => window.removedIcons[0].ref.id)).toBe("iron-plate");
	expect(await page.evaluate(() => window.review.map(entry => entry.id))).toEqual(["nauvis"]);
	await expect(tile(tab, "Iron plate")).toHaveAttribute("data-state", "Available");
	await tile(tab, "Space").click();
	await expect(tile(tab, "Nauvis")).toHaveAttribute("data-state", "On Discord");
	await expect(page.getByRole("dialog")).toHaveCount(0);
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
	await expect(tab.getByText(/permanently deletes/)).toHaveCount(0);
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
