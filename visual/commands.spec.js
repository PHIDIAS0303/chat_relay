import {test, expect} from "@playwright/test";
import {openDashboard} from "./helpers.js";

async function openCommands(page, outage = "commands") {
	await openDashboard(page, outage);
	await page.getByRole("tab", {name: "Commands"}).click();
	return page.getByRole("table", {name: "Commands in Discord"});
}
const saved = page => page.evaluate(() => window.commandSave && {...window.commandSave});
async function choose(page, field, name) {
	await page.getByRole("combobox", {name: field}).click();
	await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({hasText: name}).click();
}

test("an admin adds a command, turns it off and deletes it", async ({page}) => {
	const table = await openCommands(page);
	await expect(table.getByRole("row", {name: /online/})).toContainText("Dev One, Dev Two");
	await page.getByRole("button", {name: "Add command"}).click();
	const form = page.getByRole("dialog", {name: "Add a command"});
	await form.getByLabel("Name in Discord").fill("kick");
	await form.getByLabel("Description").fill("Remove a player");
	await form.getByLabel("Game command").fill("/kick {player}");
	await choose(page, "Game servers", "Dev One");
	await choose(page, "Discord server", "Solar");
	await form.getByRole("button", {name: "Save"}).click();
	await expect(form.getByRole("alert")).toContainText("nobody can use the command");
	expect(await saved(page)).toBeUndefined();
	await choose(page, "Roles that can use it", "Moderators");
	await form.getByRole("button", {name: "Save"}).click();
	await expect(form).toBeHidden();
	const command = {
		enabled: true, description: "Remove a player", run: "/kick {player}", servers: [1],
		guild: "100000000000000001", roles: ["300000000000000001"], people: [],
	};
	expect(await saved(page)).toEqual({name: "kick", command, expected: null});
	const row = table.getByRole("row", {name: /kick/});
	await expect(row).toContainText("1 role");
	await row.getByRole("switch").click();
	await expect(row.getByRole("switch")).not.toBeChecked();
	expect(await saved(page)).toEqual({name: "kick", command: {...command, enabled: false}, expected: command});
	await row.getByRole("button", {name: "Delete /kick"}).click();
	await page.getByRole("tooltip").getByRole("button", {name: "Delete"}).click();
	await expect(row).toHaveCount(0);
});

test("a command that cannot work is refused before it is sent, and a refusal keeps the draft", async ({page}) => {
	await openCommands(page, "commands-refused");
	await page.getByRole("button", {name: "Edit /online"}).click();
	const form = page.getByRole("dialog", {name: "Edit /online"});
	await expect(form.getByLabel("Name in Discord")).toBeDisabled();
	await form.getByLabel("Game command").fill("/sc game.print({player})");
	await form.getByRole("button", {name: "Save"}).click();
	await expect(form.getByRole("alert")).toContainText("Lua");
	expect(await saved(page)).toBeUndefined();
	await form.getByLabel("Game command").fill("/players");
	await form.getByRole("button", {name: "Save"}).click();
	await expect(form.getByRole("alert")).toContainText("Somebody else changed this command");
	await expect(form.getByLabel("Game command")).toHaveValue("/players");
});

test("without Send RCON the commands are read only, and without the permission there is no tab", async ({page}) => {
	const table = await openCommands(page, "commands-reader");
	await expect(table.getByRole("switch")).toBeDisabled();
	await expect(page.getByRole("button", {name: "Add command"})).toBeDisabled();
	await openDashboard(page);
	await expect(page.getByRole("tab", {name: "Templates"})).toBeVisible();
	await expect(page.getByRole("tab", {name: "Commands"})).toHaveCount(0);
	await page.goto("/?tab=commands");
	await expect(page.getByRole("tab", {name: "Settings"})).toHaveAttribute("aria-selected", "true");
});

for (const width of [1040, 390]) {
	test(`the commands fit at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 900});
		await openCommands(page);
		await page.clock.runFor(1000);
		await page.screenshot({path: `dist/commands-${width}.png`});
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		await page.getByRole("button", {name: "Edit /online"}).click();
		await expect(page.getByRole("dialog")).toContainText("Moderators");
		await page.clock.runFor(1000);
		await page.screenshot({path: `dist/commands-form-${width}.png`});
	});
}
