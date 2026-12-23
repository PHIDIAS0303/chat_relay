import {test, expect} from "@playwright/test";
import {openDashboard} from "./helpers.js";

test("the Factorio sample uses an exported iron plate and limits pasted prefixes by character", async ({page}) => {
	await openDashboard(page, "exported");
	const field = page.getByLabel("In-game prefix", {exact: true});
	const preview = page.getByLabel("Factorio preview");
	const plate = preview.locator('img[title=":iron_plate:"]');
	await expect(plate).toBeVisible();
	await expect.poll(() => plate.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
	await field.fill("[Discord🚀]extra");
	await expect(field).toHaveValue("[Discord🚀]");
	await expect(preview).toHaveText("[Discord🚀] Ada: Any spare iron plates?");
});

test("inserting at the prefix limit preserves the suffix and handles padded pastes like the CLI", async ({page}) => {
	await openDashboard(page);
	const field = page.getByLabel("In-game prefix", {exact: true});
	await field.fill("  [Our  Chat] ");
	await expect(field).toHaveValue("[Our Chat]");
	await field.press("End");
	await field.press("ArrowLeft");
	await page.keyboard.insertText("!");
	await expect(field).toHaveValue("[Our Chat]");
	await field.fill("[discord]");
	await field.press("End");
	await field.press("ArrowLeft");
	await page.keyboard.insertText("🚀!");
	await expect(field).toHaveValue("[discord🚀]");
	await field.press("Backspace");
	await expect(field).toHaveValue("[discord]");
});

test("a repeated character at the end of a prefix paste is part of the insertion", async ({page}) => {
	await openDashboard(page);
	const field = page.getByLabel("In-game prefix", {exact: true});
	await field.fill("123456789");
	await field.press("End");
	await page.keyboard.insertText("X9");
	await expect(field).toHaveValue("123456789X");
	await field.press("Control+a");
	await page.keyboard.insertText("ABCDEFGHIJX");
	await expect(field).toHaveValue("ABCDEFGHIJ");
});

test("collapsing spaces on prefix replacement leaves the caret before the closing bracket", async ({page}) => {
	await openDashboard(page);
	const field = page.getByLabel("In-game prefix", {exact: true});
	await field.fill("[Our Chat]");
	await field.press("End");
	await field.press("ArrowLeft");
	await field.press("Control+Shift+ArrowLeft");
	await page.keyboard.insertText(" Team");
	await expect(field).toHaveValue("[Our Team]");
	await field.press("Backspace");
	await expect(field).toHaveValue("[Our Tea]");
});

test("committing an IME edit at the prefix limit preserves the original characters and caret", async ({page}) => {
	await openDashboard(page);
	const field = page.getByLabel("In-game prefix", {exact: true});
	await field.fill("[Our Chat]");
	await field.press("End");
	await field.press("ArrowLeft");
	const session = await page.context().newCDPSession(page);
	await session.send("Input.imeSetComposition", {text: "中文", selectionStart: 2, selectionEnd: 2});
	await session.send("Input.insertText", {text: "中文"});
	await session.detach();
	await expect(field).toHaveValue("[Our Chat]");
	await field.press("Backspace");
	await expect(field).toHaveValue("[Our Cha]");
});

test("a legacy prefix loses just one character on Backspace or Delete and can be discarded", async ({page}) => {
	await openDashboard(page, "legacy-prefix");
	const field = page.getByLabel("In-game prefix", {exact: true});
	for (const [position, key, expected] of [
		["End", "Backspace", "[Our Discord"],
		["Home", "Delete", "Our Discord]"],
	]) {
		await field.press(position);
		await field.press(key);
		await expect(field).toHaveValue(expected);
		await expect(page.getByRole("button", {name: "Apply"})).toBeDisabled();
		await page.getByRole("button", {name: "Revert"}).click();
		await expect(field).toHaveValue("[Our Discord]");
	}
	await field.fill("  [Our  Chat] ");
	await expect(field).toHaveValue("[Our Chat]");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("a legacy prefix can shrink in place without growing or saving an overlong draft", async ({page}) => {
	await openDashboard(page, "legacy-prefix");
	const field = page.getByLabel("In-game prefix", {exact: true});
	const save = page.getByRole("button", {name: "Apply"});
	await field.press("End");
	await field.press("ArrowLeft");
	for (const expected of ["[Our Discor]", "[Our Disco]"]) {
		await field.press("Backspace");
		await expect(field).toHaveValue(expected);
		await expect(save).toBeDisabled();
	}
	await page.keyboard.insertText("!");
	await expect(field).toHaveValue("[Our Disco]");
	await expect(save).toBeDisabled();
	await field.press("Backspace");
	await expect(field).toHaveValue("[Our Disc]");
	await expect(page.getByLabel("Factorio preview")).toContainText("[Our Disc] Ada");
	await save.click();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites?.["chat_relay.in_game_prefix"]))
		.toBe("[Our Disc]");
});

test("a legacy prefix shows its fallback until an operator confirms a reset", async ({page}) => {
	await openDashboard(page, "legacy-prefix");
	const field = page.getByLabel("In-game prefix", {exact: true});
	await expect(field).toHaveValue("[Our Discord]");
	await expect(page.getByRole("alert")).toContainText("Use at most 10 characters");
	await expect(page.getByLabel("Factorio preview")).toContainText("[discord] Ada");
	await page.getByRole("button", {name: "Reset in-game prefix"}).click();
	await expect(field).toHaveValue("[discord]");
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog").getByRole("cell"))
		.toHaveText(['Invalid prefix (using "[discord]")', '"[discord]"']);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites?.["chat_relay.in_game_prefix"]))
		.toBe("[discord]");
});

test("previews the in-game prefix, reviews a clear and saves only on confirmation", async ({page}) => {
	await openDashboard(page);
	const field = page.getByLabel("In-game prefix", {exact: true});
	const preview = page.getByLabel("Factorio preview");
	const save = page.getByRole("button", {name: "Apply"});
	await expect(preview).toHaveText("[discord] Ada: Any spare iron plates?");
	await expect(preview.locator("img")).toHaveCount(0);
	await field.fill("[Discord]");
	await expect(preview).toHaveText("[Discord] Ada: Any spare iron plates?");
	const reset = page.getByRole("button", {name: "Reset in-game prefix"});
	await reset.hover();
	await expect(page.getByRole("tooltip")).toHaveText("Reset prefix to [discord]");
	await reset.click();
	await expect(field).toHaveValue("[discord]");
	await expect(save).toHaveCount(0);
	await field.fill("[gps=1,2]");
	await expect(page.getByRole("alert")).toContainText("plain text");
	await expect(save).toBeDisabled();
	await field.clear();
	await expect(preview).toHaveText("Ada: Any spare iron plates?");
	await expect(field).toHaveAccessibleDescription("No prefix. Reset restores [discord].");
	await save.click();
	const review = page.getByRole("dialog", {name: "Review 1 change"});
	await expect(review.getByRole("cell")).toHaveText(['"[discord]"', "No prefix"]);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await review.getByText("Confirm save").click();
	await expect(page.locator(".change-review")).toHaveCount(0);
	expect(await page.evaluate(() => window.controllerWrites)).toEqual({"chat_relay.in_game_prefix": ""});
	await field.fill("[Team]");
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(field).toHaveValue("");
});
