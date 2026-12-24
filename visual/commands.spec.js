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
	await form.getByLabel("Name in Discord").fill("warn");
	await form.getByLabel("Description").fill("Remove a player");
	await form.getByLabel("Game command").fill("/warn {player}");
	await choose(page, "Game servers", "Dev One");
	await choose(page, "Discord server", "Solar");
	await choose(page, "Roles that can use it", "Moderators");
	await form.getByRole("button", {name: "Save"}).click();
	await expect(form).toBeHidden();
	const command = {
		enabled: true, allServers: false, description: "Remove a player", run: "/warn {player}", servers: [1],
		guild: "100000000000000001", roles: ["300000000000000001"], people: [],
	};
	expect(await saved(page)).toEqual({name: "warn", command, expected: null});
	const row = table.getByRole("row", {name: /warn/});
	await expect(row).toContainText("1 role");
	await row.getByRole("switch").click();
	await expect(row.getByRole("switch")).not.toBeChecked();
	expect(await saved(page)).toEqual({name: "warn", command: {...command, enabled: false}, expected: command});
	await row.getByRole("button", {name: "Delete /warn"}).click();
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
	await form.getByRole("button", {name: "Save"}).click();
	await expect(form).toBeHidden();
	expect((await saved(page)).expected.description).toBe("Changed by Bo");
});

test("people are found by name or ID, and shown by name", async ({page}) => {
	await openCommands(page);
	await page.getByRole("button", {name: "Edit /online"}).click();
	const form = page.getByRole("dialog", {name: "Edit /online"});
	const field = form.getByRole("combobox", {name: "People who can use it"});
	const options = page.locator(".ant-select-dropdown:visible .ant-select-item-option");
	await field.pressSequentially("ada");
	await page.clock.runFor(400);
	await expect(options).toHaveText(["Ada (ada_l)", "Adam (adam)"]);
	expect(await page.evaluate(() => window.peopleAsked)).toEqual(["ada"]);
	await options.first().click();
	await field.fill("400000000000000002");
	await page.clock.runFor(400);
	await options.filter({hasText: "Adam"}).click();
	await field.fill("999999999999999999");
	await page.clock.runFor(400);
	await options.filter({hasText: "Use the ID"}).click();
	const chosen = form.locator(".ant-select").filter({
		has: page.getByRole("combobox", {name: "People who can use it"}),
	}).locator(".ant-select-selection-item");
	await expect(chosen).toHaveText(["Ada", "Adam", "999999999999999999"]);
	await page.clock.runFor(1000);
	await page.screenshot({path: "dist/commands-people.png"});
	await form.getByText("Offer “All servers”").click();
	await form.getByRole("button", {name: "Save"}).click();
	await expect(form).toBeHidden();
	expect((await saved(page)).command).toMatchObject({
		people: ["400000000000000001", "400000000000000002", "999999999999999999"], allServers: true,
	});
	await expect(page.getByRole("row", {name: /online/})).toContainText("all at once");
});

test("the search for people says when Discord cannot be asked", async ({page}) => {
	await openCommands(page, "commands-offline");
	await page.getByRole("button", {name: "Edit /online"}).click();
	await page.getByRole("combobox", {name: "People who can use it"}).pressSequentially("ada");
	await page.clock.runFor(400);
	await expect(page.locator(".ant-select-dropdown:visible")).toContainText("Discord did not answer");
});

test("a new command cannot take the name of another one", async ({page}) => {
	await openCommands(page);
	await page.getByRole("button", {name: "Add command"}).click();
	const form = page.getByRole("dialog", {name: "Add a command"});
	await form.getByLabel("Name in Discord").fill("online");
	await form.getByLabel("Description").fill("Mine");
	await form.getByLabel("Game command").fill("/players");
	await choose(page, "Game servers", "Dev One");
	await choose(page, "Discord server", "Solar");
	await choose(page, "Roles that can use it", "Moderators");
	await form.getByRole("button", {name: "Save"}).click();
	await expect(form.getByRole("alert")).toContainText("/online exists already");
	expect(await saved(page)).toBeUndefined();
});

test("a deleted command that Discord still shows is explained", async ({page}) => {
	await openCommands(page, "commands-offline");
	await page.getByRole("button", {name: "Delete /online"}).click();
	await page.getByRole("tooltip").getByRole("button", {name: "Delete"}).click();
	await expect(page.locator(".cr-commands").getByRole("status")).toContainText("Discord could not be told");
	await expect(page.getByRole("row", {name: /online/})).toHaveCount(0);
});

const sent = page => page.evaluate(() => window.sentToGame);

test("Run now asks for the values, runs one line on the chosen server and shows the reply", async ({page}) => {
	await openCommands(page);
	await page.getByRole("button", {name: "Run /kick now"}).click();
	const dialog = page.getByRole("dialog", {name: "Run /kick now"});
	await dialog.getByLabel("Player").fill("Ada /quit");
	await dialog.getByLabel("Number").fill("5");
	await dialog.getByRole("button", {name: "Run now"}).click();
	await expect(dialog.getByRole("alert")).toContainText("without spaces");
	expect(await sent(page)).toBeUndefined();
	await dialog.getByLabel("Player").fill("Ada");
	await dialog.getByRole("button", {name: "Run now"}).click();
	await expect(dialog.getByLabel("Reply")).toContainText("Ada (online)");
	expect(await sent(page)).toEqual({instanceId: 1, command: "/kick Ada 5"});
	await page.clock.runFor(1000);
	await page.screenshot({path: "dist/commands-run.png"});
});

test("Run now cannot choose a stopped server, and says that a command without a reply may have run", async ({page}) => {
	await openCommands(page, "commands-refused");
	await page.getByRole("button", {name: "Run /online now"}).click();
	const dialog = page.getByRole("dialog", {name: "Run /online now"});
	await dialog.locator(".ant-select").click();
	await expect(page.locator(".ant-select-item-option-disabled")).toHaveText("Dev Two (not running)");
	await page.keyboard.press("Escape");
	await dialog.getByRole("button", {name: "Run now"}).click();
	await expect(dialog.getByRole("alert")).toContainText("may or may not have run");
	await expect(dialog.getByRole("alert")).toContainText("Session closed");
});

test("without Send RCON the commands are read only, and without the permission there is no tab", async ({page}) => {
	const table = await openCommands(page, "commands-reader");
	await expect(table.getByRole("row", {name: /online/}).getByRole("switch")).toBeDisabled();
	await expect(page.getByRole("button", {name: "Add command"})).toBeDisabled();
	await expect(page.getByRole("button", {name: "Run /online now"})).toBeDisabled();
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
