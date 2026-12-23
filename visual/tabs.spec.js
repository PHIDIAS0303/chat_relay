import {test, expect} from "@playwright/test";
import {openDashboard, openTemplates} from "./helpers.js";

test("a template draft survives a trip to Emojis and back and stays in the review", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const template = page.getByLabel("Message template", {exact: true});
	await template.fill("{content} from {instance_name}");
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(page.locator(".change-review")).toHaveCount(0);
	await page.goBack();
	await expect(template).toBeVisible();
	await expect(template).toHaveValue("{content} from {instance_name}");
	await page.getByRole("button", {name: "Apply"}).click();
	const review = page.getByRole("dialog", {name: "Review 1 change"});
	await expect(review.getByRole("row", {name: /Message template/})).toContainText("{content} from {instance_name}");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});
