import {basename, dirname} from "node:path";
import {pathToFileURL} from "node:url";
import {expect, test} from "@playwright/test";
import {generate} from "../scripts/acceptance/capture.mjs";

test("offline review enlarges samples and gates the exact publish command", async ({browser, page}, info) => {
	const file = await generate(browser, info.outputPath("acceptance"));
	const id = basename(dirname(file));
	await page.context().setOffline(true);
	await page.goto(pathToFileURL(file).href);
	const shots = page.locator("main img");
	await expect(shots).toHaveCount(12);
	await shots.evaluateAll(images => Promise.all(images.map(img => img.decode())));
	await page.getByRole("button", {name: /separate join and leave/}).click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await page.keyboard.press("Escape");
	const command = page.locator("code");
	await expect(command).toBeHidden();
	for (const pass of await page.getByRole("radio", {name: "Pass"}).all()) { await pass.check(); }
	await expect(command).toBeVisible();
	await expect(command).toHaveText(`pnpm run acceptance:publish --approve ${id}`);
	await page.setViewportSize({width: 390, height: 844});
	expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
	await page.getByRole("radio", {name: "Needs changes"}).nth(2).check();
	await page.getByLabel("Shared emojis feedback").fill("Review the entity label");
	await expect(command).toBeHidden();
	const summary = page.getByLabel("Review summary");
	await expect(summary).toHaveValue(/Shared emojis · Needs changes · Review the entity label/);
});
