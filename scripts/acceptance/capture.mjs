import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {chromium, expect} from "@playwright/test";
import {allMatches, editEvent, openDashboard, openIcons} from "../../visual/helpers.js";
import {makePack, savePack} from "./pack.mjs";

async function templates(page, capture) {
	await openDashboard(page);
	const notices = page.locator(".cr-notices");
	await expect(notices.getByRole("switch", {name: "Detect transfers and reconnects"})).toBeChecked();
	for (const name of ["Player joins", "Player leaves"]) {
		await expect(notices.getByRole("button", {name: `Edit ${name} template`})).toBeVisible();
	}
	await capture("notifications", notices);
	await notices.getByRole("button", {name: "Edit Rocket launched template"}).click();
	const editor = page.locator(".cr-template-stack");
	const preview = editor.locator(".cr-preview-card");
	await expect(preview).toContainText("100 rockets launched");
	await expect(editor).toContainText("1,000, 2,000, 5,000");
	await capture("rocket", editor);
	for (const [name, message] of [
		["transfer", "moved from Nauvis Hub to Fulgora"], ["reconnect", "reconnected to Fulgora"],
	]) {
		await editEvent(page, `Player ${name}`);
		await expect(preview).toContainText(`${message} · 3 online`);
		await capture(name, editor);
	}

	await editEvent(page, "Player chat");
	const sample = preview.getByRole("img", {name: /Sample Atlas/});
	await expect(preview).toContainText("Nauvis (-23.5, 18)");
	await expect(sample).toHaveAttribute("src", /assets\/atlas-sample-[\w-]+\.jpg$/);
	await sample.evaluate(img => img.decode());
	await capture("coordinates", editor);
	await editor.getByRole("button", {name: "About enhanced pings"}).hover();
	const guide = page.getByRole("link", {name: /Enhanced pings with maps/});
	await expect(guide).toBeVisible();
	await expect(guide).toHaveAttribute("href", /docs\/atlas.md$/);
	await capture("guide", editor, true);
	await page.mouse.move(0, 0);
	await expect(guide).toBeHidden();
	const modes = editor.getByLabel("Ping coordinates", {exact: true});
	await modes.getByText("As typed", {exact: true}).click();
	await expect(preview).toContainText("[gps=-23.5,18,nauvis]");
	await expect(sample).toHaveCount(0);
	await capture("raw", editor);
	await modes.getByText("Off", {exact: true}).click();
	await expect(preview).toContainText("Copper is running low");
	await expect(preview).not.toContainText(/gps=|Nauvis \(-23/);
	await capture("off", editor);
}

async function emojis(page, capture) {
	const tab = await openIcons(page, "partial-alias");
	const catalog = tab.locator(".ir section").first();
	const search = tab.getByRole("searchbox");
	await search.fill("plate");
	await search.blur();
	await expect(tab.locator(".ir-list tbody tr")).toHaveCount(1);
	await expect(tab.locator(".ir-list")).toContainText(":iron_plate:");
	await capture("shared", catalog);
	await tab.getByRole("button", {name: "Remove from Discord for Iron plate"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Linked objects in this pack");
	await expect(dialog.locator(".ir-linked")).toContainText("Iron plate");
	await expect(dialog.locator(".ir-linked")).not.toContainText("Placed plate");
	await capture("links", dialog.locator(".ant-modal-content"));
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
	await tab.getByRole("button", {name: "All", exact: true}).click();
	await tab.getByLabel("Filter icons").selectOption("entity");
	await search.fill("placed");
	await search.blur();
	await expect(allMatches(tab)).toHaveAccessibleName(/1 of 2 selectable/);
	await expect(tab.getByRole("checkbox", {name: "Placed plate"})).toBeDisabled();
	await expect(tab.getByRole("checkbox", {name: "Placed pump"})).toBeEnabled();
	await capture("entities", catalog);
	await page.setViewportSize({width: 390, height: 860});
	await search.fill("placed plate");
	await search.blur();
	await expect(tab.getByRole("checkbox", {name: "1 match · No bulk actions"})).toBeDisabled();
	await capture("mobile", catalog);
}

export async function generate(browser, root) {
	const captures = new Map();
	async function capture(key, locator, keepHover = false) {
		if (!keepHover) {
			await locator.page().mouse.move(0, 0);
			await locator.evaluate(el => document.fonts.ready.then(() => el.scrollIntoView({block: "center"})));
		}
		const image = await locator.screenshot({animations: "disabled"});
		captures.set(`${key}.png`, image);
	}

	for (const run of [templates, emojis]) {
		const page = await browser.newPage({
			baseURL: "http://dashboard.test", viewport: {width: 1120, height: 1180},
			locale: "en-US", timezoneId: "America/New_York", colorScheme: "dark", reducedMotion: "reduce",
			serviceWorkers: "block",
		});
		page.setDefaultTimeout(6000);
		await run(page, capture);
		const writes = await page.evaluate(() => window.controllerWrites ?? window.testNotice ?? window.removedIcons);
		expect(writes).toBeUndefined();
		await page.close();
	}
	const pack = await makePack(name => captures.get(name));
	return savePack(root, pack);
}

if (import.meta.main) {
	const browser = await chromium.launch();
	try {
		const file = await generate(browser, resolve("dist/acceptance"));
		process.stdout.write(`Review screenshots offline: ${pathToFileURL(file)}\n`);
	} finally {
		await browser.close();
	}
}
