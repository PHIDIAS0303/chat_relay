import {test, expect} from "@playwright/test";
import {clearPicker, openDashboard, openTemplates} from "./helpers.js";

for (const outage of ["save-error", "save-and-refresh-error"]) {
	test(`the save bar keeps the next action reachable on mobile after ${outage}`, async ({page}) => {
		await page.setViewportSize({width: 390, height: 720});
		await openDashboard(page, outage);
		const apply = page.getByRole("button", {name: "Apply"});
		const confirm = page.getByRole("button", {name: "Confirm save"});
		const prefix = page.getByLabel("In-game prefix", {exact: true});
		await prefix.fill("[Mine]");
		await apply.click();
		await page.evaluate(() => { window.failWrite = true; });
		await confirm.click();
		const notice = page.getByRole("region", {name: "Unsaved changes"}).getByRole("alert");
		await expect(notice).toContainText("Could not confirm the save");
		if (outage === "save-and-refresh-error") { await expect(notice).toContainText("could not refresh"); }
		await expect(notice).not.toContainText("Internal");
		await expect(prefix).toHaveValue("[Mine]");
		await expect(apply).toBeInViewport({ratio: 1});
		await expect(page.getByRole("button", {name: "Revert"})).toBeInViewport({ratio: 1});
		await apply.click();
		await expect(notice).toHaveCount(0);
		await confirm.click();
		await expect(apply).toBeHidden();
		expect(await page.evaluate(() => window.controllerWrites)).toEqual({"chat_relay.in_game_prefix": "[Mine]"});
	});
}

test("one change and several changes use the same comparison grouped by owner", async ({page}) => {
	await openDashboard(page);
	const apply = page.getByRole("button", {name: "Apply"});
	const dialog = page.getByRole("dialog");
	const controller = dialog.getByRole("table", {name: "Controller"});
	await page.getByLabel("In-game prefix", {exact: true}).fill("[Relay]");
	await apply.click();
	await expect(dialog).toHaveAccessibleName("Review 1 change");
	await expect(controller.getByRole("columnheader")).toHaveText(["Controller", "Current", "New"]);
	await expect(controller.getByRole("cell")).toHaveText(['"[discord]"', '"[Relay]"']);
	await dialog.getByRole("button", {name: "Back to editing"}).press("Escape");
	await expect(dialog).toBeHidden();
	await expect(apply).toBeFocused();
	await clearPicker(page, "Discord channel for Dev Two");
	await page.getByRole("button", {name: "Factorio", exact: true}).click();
	await apply.click();
	await expect(controller.getByRole("rowheader")).toHaveCount(2);
	await expect(dialog.getByRole("table", {name: "Dev Two"}).getByRole("rowheader")).toHaveCount(1);
	await expect(dialog.getByRole("columnheader", {name: "Controller"})).toHaveCount(1);
	await dialog.getByRole("button", {name: "Back to editing"}).click();
	await expect(apply).toBeFocused();
	expect(await page.evaluate(() => [window.controllerWrites, window.instanceWrites])).toEqual([undefined, undefined]);
});

test("long templates scroll inside the review with both actions visible on a small screen", async ({page}) => {
	await page.setViewportSize({width: 360, height: 500});
	await openDashboard(page);
	await openTemplates(page);
	const text = `${"two  words\n".repeat(10)}${"x".repeat(78)} {content}`;
	await page.getByLabel("Message template", {exact: true}).fill(text);
	await page.getByRole("button", {name: "Apply"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog.getByRole("cell").last()).toHaveText(text);
	const list = dialog.locator(".change-review-list");
	expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight)).toBe(true);
	await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
	await expect(dialog.getByRole("button", {name: "Confirm save"})).toBeInViewport({ratio: 1});
	await expect(dialog.getByRole("button", {name: "Back to editing"})).toBeInViewport({ratio: 1});
	await dialog.getByRole("button", {name: "Back to editing"}).press("Escape");
	await expect(dialog).toBeHidden();
	await expect(page.getByLabel("Message template", {exact: true})).toHaveValue(text);
});

for (const [change, picker, review, field] of [
	["prefix", null, 'In-game prefix "[Theirs]" "[Mine]"', "in_game_prefix"],
	["route", "Discord channel for Dev Two", "Dev Two Chat channel Solar / #operations Inherit", "channel_id"],
	["maintenance", "Maintenance channel for Dev One", "Dev One Maintenance channel Solar / #outpost Inherit",
		"maintenance_channel_id"],
]) {
	test(`a late ${change} change is protected and the very next review sees it`, async ({page}) => {
		await openDashboard(page, `late-${change}-conflict`);
		const apply = page.getByRole("button", {name: "Apply"});
		const confirm = page.getByRole("button", {name: "Confirm save"});
		const dialog = page.getByRole("dialog");
		// In the mixed save the controller write succeeds before the instance refuses its part.
		if (change !== "maintenance") { await page.getByLabel("In-game prefix", {exact: true}).fill("[Mine]"); }
		if (picker) { await clearPicker(page, picker); }
		await apply.click();
		await confirm.click();
		await expect(dialog).toBeHidden();
		const result = await page.evaluate(() => [window.controllerWrites, window.instanceWrites]);
		expect(result[0]).toEqual(change === "route" ? {"chat_relay.in_game_prefix": "[Mine]"} : undefined);
		expect(result[1]).toBeUndefined();
		await expect(page.getByRole("alert")).toContainText("Changed since your review");
		await apply.click();
		await expect(page.getByRole("alert")).toHaveCount(0);
		await expect(dialog.getByRole("row", {name: review})).toBeVisible();
		if (picker) { await expect(dialog).not.toContainText("In-game prefix"); }
		await confirm.click();
		await expect(apply).toHaveCount(0);
		const saved = await page.evaluate(() => [window.controllerWrites, window.instanceWrites]);
		expect(saved[picker ? 1 : 0]).toEqual({[`chat_relay.${field}`]: picker ? "" : "[Mine]"});
	});
}

test("a late refusal refreshes all remaining rows and leaves completed changes out of the review", async ({page}) => {
	await openDashboard(page, "late-both-conflict");
	const apply = page.getByRole("button", {name: "Apply"});
	const confirm = page.getByRole("button", {name: "Confirm save"});
	const dialog = page.getByRole("dialog");
	await page.getByLabel("In-game prefix", {exact: true}).fill("[Mine]");
	await clearPicker(page, "Maintenance channel for Dev One");
	await clearPicker(page, "Discord channel for Dev Two");
	await apply.click();
	await confirm.click();
	await expect(dialog).toBeHidden();
	expect(await page.evaluate(() => window.controllerWrites)).toEqual({"chat_relay.in_game_prefix": "[Mine]"});
	expect(await page.evaluate(() => window.savedInstances)).toBeUndefined();

	await apply.click();
	await expect(dialog).not.toContainText("In-game prefix");
	await expect(dialog.getByRole("row", {name: "Dev One Maintenance channel Solar / #outpost Inherit"})).toBeVisible();
	await expect(dialog.getByRole("row", {name: "Dev Two Chat channel Solar / #operations Inherit"})).toBeVisible();
	await confirm.click();
	await expect(apply).toHaveCount(0);
	expect(await page.evaluate(() => window.savedInstances)).toEqual([1, 2]);
});

test("when another admin already cleared the same override no retry is required", async ({page}) => {
	await openDashboard(page, "late-same-conflict");
	const apply = page.getByRole("button", {name: "Apply"});
	await clearPicker(page, "Discord channel for Dev Two");
	await apply.click();
	await page.getByRole("button", {name: "Confirm save"}).click();
	await expect(apply).toHaveCount(0);
	expect(await page.evaluate(() => window.instanceWrites)).toBeUndefined();
	await expect(page.getByRole("alert")).toHaveText(
		"Changed since your review: Dev Two · Chat channel. Review any remaining edits.",
	);
	await page.getByRole("button", {name: "Dismiss message"}).click();
	await expect(page.locator(".change-review")).toHaveCount(0);
});

test("a save that would replace another admin's change is refused, reviewed again and then stored", async ({page}) => {
	await openDashboard(page, "settings-conflict");
	const prefix = page.getByLabel("In-game prefix", {exact: true});
	const apply = page.getByRole("button", {name: "Apply"});
	const confirm = page.getByRole("button", {name: "Confirm save"});
	const dialog = page.getByRole("dialog");
	const written = () => page.evaluate(() => [window.controllerWrites, window.instanceWrites]);
	await prefix.fill("[Mine]");
	await clearPicker(page, "Discord channel for Dev Two");
	await apply.click();
	await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
	await confirm.click();

	await expect(page.getByRole("alert")).toHaveText(
		"Changed since your review: In-game prefix, Dev Two · Chat channel. Your edits are kept. Review them again.",
	);
	expect(await written()).toEqual([undefined, undefined]);
	await expect(dialog).toBeHidden();
	await expect(prefix).toHaveValue("[Mine]");

	await apply.click();
	await expect(dialog.getByRole("row", {name: 'In-game prefix "[Theirs]" "[Mine]"'})).toBeVisible();
	await expect(dialog.getByRole("row", {name: "Dev Two Chat channel Solar / #operations Inherit"})).toBeVisible();
	await confirm.click();
	await expect(apply).toHaveCount(0);
	expect(await written()).toEqual([{"chat_relay.in_game_prefix": "[Mine]"}, {"chat_relay.channel_id": ""}]);

	// The same admin goes on without reloading the page.
	await prefix.fill("[Next]");
	await apply.click();
	await confirm.click();
	await expect(apply).toHaveCount(0);
	expect((await written())[0]).toEqual({"chat_relay.in_game_prefix": "[Next]"});
});
