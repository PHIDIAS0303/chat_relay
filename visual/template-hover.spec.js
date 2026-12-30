import {test, expect} from "@playwright/test";
import {editEvent, openDashboard, openTemplates, pluginToggle} from "./helpers.js";

test("notification pencils open previews of unsaved game and plugin wording without delivery", async ({page}) => {
	await openDashboard(page, "provider");
	await pluginToggle(page, "surface export").click();
	await openTemplates(page);
	await (await editEvent(page, "Player joins")).fill("Welcome **{user}**!");
	await (await editEvent(page, "Surface export finished", "surface export")).fill("Ready for download");
	await page.getByRole("tab", {name: "Settings"}).click();
	for (const [label, text] of [
		["Player joins", "Welcome Ada!"], ["Player leaves", "Ada left"],
		["Surface export finished", "Ready for download"],
	]) {
		const button = page.getByRole("button", {name: `Edit ${label} template`});
		await expect(button).toHaveText("");
		await button.click();
		await expect(page.locator(".cr-preview-card")).toContainText(text);
		const icon = await page.locator(".cr-template h3 svg").getAttribute("data-icon");
		await page.getByRole("tab", {name: "Settings"}).click();
		await expect(button.locator("..").locator("svg").first()).toHaveAttribute("data-icon", icon);
	}
	expect(await page.evaluate(() => window.controllerWrites ?? window.testNotice)).toBeUndefined();
});

test("a variable highlights repeated values and code without matching literals", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const field = await editEvent(page, "Achievements");
	const user = page.getByRole("button", {name: "Insert {user} in achievements"});
	const card = page.locator(".cr-preview-card .cr-message");
	const lights = card.locator("mark");
	const draft = "Ada **{user}** `{user}` earned {achievement}";
	await field.fill(draft);
	const original = await card.innerText();
	await user.hover();
	await expect(lights).toHaveText(["Ada", "Ada"]);
	await expect(card.locator("strong mark")).toHaveText("Ada");
	await expect(card.locator("code mark")).toHaveText("Ada");
	expect(await card.innerText()).toBe(original);
	await field.hover();
	await expect(lights).toHaveCount(0);
	await page.getByRole("button", {name: "Insert {achievement} in achievements"}).focus();
	await expect(lights).toHaveText(["Getting on track"]);
	await field.focus();
	await expect(lights).toHaveCount(0);
	await expect(field).toHaveValue(draft);
	expect(await page.evaluate(() => window.controllerWrites ?? window.testNotice)).toBeUndefined();
});

test("hover preserves Discord markdown boundaries even beside underscores", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const field = await editEvent(page, "Player joins");
	await field.fill("{user}_joined_");
	const card = page.locator(".cr-preview-card .cr-message");
	await expect(card).toHaveText("[Nauvis Hub] Ada_joined_");
	await page.getByRole("button", {name: "Insert {user} in player joins"}).hover();
	await expect(card.locator("mark")).toHaveText("Ada");
	await expect(card).toHaveText("[Nauvis Hub] Ada_joined_");
});

test("default event fields and formatted clocks light up without editing", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const card = page.locator(".cr-preview-card");
	await page.getByRole("button", {name: "{datetime}", exact: true}).hover();
	await expect(page.getByRole("tooltip")).toContainText("Discord time");
	const shared = page.getByLabel("Message template", {exact: true});
	await shared.fill("{datetime:T} [{instance_name}] {content}");
	await page.getByRole("button", {name: "{datetime}", exact: true}).hover();
	await expect(card.locator(".cr-timestamp mark")).toBeVisible();
	const field = await editEvent(page, "Achievements");
	await page.getByRole("button", {name: "Insert {achievement} in achievements"}).hover();
	await expect(card.locator("mark")).toHaveText(["Getting on track"]);
	await expect(field).toHaveValue("**`{user}`** unlocked an achievement! 🏆");
});

test("unused variables show examples and nested content highlights only the original message", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const field = await editEvent(page, "Player joins");
	await field.fill("Hello {user}!");
	await page.getByRole("button", {name: "Insert {online} in player joins"}).hover();
	await expect(page.getByRole("tooltip")).toContainText("3");
	await page.getByRole("button", {name: "Insert {content} in player joins"}).hover();
	await expect(page.getByRole("tooltip")).toContainText("Ada joined the game");
	await field.fill("Welcome **{content}**!");
	await page.getByRole("button", {name: "Insert {content} in player joins"}).hover();
	const card = page.locator(".cr-preview-card");
	await expect(card.locator("mark")).toHaveText(["Ada", " joined the game · 3 online"]);
	await expect(field).toHaveValue("Welcome **{content}**!");
});

for (const [label, name, value, template, custom = value] of [
	["Research Complete", "technology_name", "Mining productivity", "{technology_name} is done"],
	["Research Complete", "technology_level", "6", "Level {technology_level}"],
	["Player kicks", "reason", "Spamming", "{reason}"],
	["Player deaths", "cause", "a big biter", "{user} lost to {cause}"],
	["Rocket launched", "count", "100", "Launch number {count}!"],
]) {
	test(`{${name}} lights up in the default and in a custom message`, async ({page}) => {
		await openDashboard(page);
		await openTemplates(page);
		const field = await editEvent(page, label);
		const button = page.getByRole("button", {name: `Insert {${name}} in ${label.toLowerCase()}`});
		const lights = page.locator(".cr-preview-card mark");
		for (const draft of ["", template]) {
			await field.fill(draft);
			await button.hover();
			await expect(lights).toHaveText([draft ? custom : value]);
			await field.hover();
			await expect(lights).toHaveCount(0);
		}
	});
}
