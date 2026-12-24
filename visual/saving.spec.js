import {test, expect} from "@playwright/test";
import {clearPicker, openDashboard} from "./helpers.js";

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

	await expect.poll(() => page.evaluate(() => window.saveError)).toBe(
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
