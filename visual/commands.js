import {expect} from "@playwright/test";
import {openDashboard} from "./helpers.js";

export const saved = page => page.evaluate(() => window.commandSave && {...window.commandSave});
export const button = (root, name) => root.getByRole("button", {name, exact: true});
export const click = (root, name) => button(root, name).click();

export async function openCommands(page, outage = "commands") {
	await openDashboard(page, outage);
	await page.getByRole("tab", {name: "Commands"}).click();
	await expect(button(page, "Add command")).toBeVisible();
	return page.getByRole("tabpanel", {name: "Commands"});
}

export async function pick(page, name) {
	const compact = page.getByRole("combobox", {name: "Choose a command"});
	if (await compact.isVisible()) {
		await compact.selectOption(name);
	} else {
		await page.getByRole("complementary").getByRole("button", {name: `/${name}`}).click();
	}
	await expect(page.getByRole("heading", {name: `/${name}`, exact: true})).toBeVisible();
}

export async function choose(page, field, name) {
	await page.getByRole("combobox", {name: field}).press("Enter");
	await page.getByRole("option", {name, exact: true}).click();
}
