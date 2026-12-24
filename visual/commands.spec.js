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
	await form.getByLabel("Game command").fill("/warn");
	await form.getByRole("button", {name: "Add parameter"}).click();
	await form.getByLabel("Name of parameter 1").fill("player");
	await choose(page, "Game servers", "Dev One");
	await choose(page, "Discord server", "Solar");
	await choose(page, "Roles that can use it", "Moderators");
	await form.getByRole("button", {name: "Save"}).click();
	await expect(form).toBeHidden();
	const command = {
		enabled: true, allServers: false, description: "Remove a player", run: "/warn", servers: [1],
		parameters: [{name: "player", type: "player", description: ""}],
		guild: "100000000000000001", roles: ["300000000000000001"], people: [],
	};
	expect(await saved(page)).toEqual({name: "warn", command, expected: null, replace: false});
	const row = table.getByRole("row", {name: /warn/});
	await expect(row).toContainText("1 role");
	await row.getByRole("switch").click();
	await expect(row.getByRole("switch")).not.toBeChecked();
	expect(await saved(page)).toEqual({
		name: "warn", command: {...command, enabled: false}, expected: command, replace: false,
	});
	await row.getByRole("button", {name: "Delete /warn"}).click();
	await page.getByRole("tooltip").getByRole("button", {name: "Delete"}).click();
	await expect(row).toHaveCount(0);
});

test("a command that cannot work is refused before it is sent, and a refusal keeps the draft", async ({page}) => {
	await openCommands(page, "commands-refused");
	await page.getByRole("button", {name: "Edit /online"}).click();
	const form = page.getByRole("dialog", {name: "Edit /online"});
	await expect(form.getByLabel("Name in Discord")).toBeDisabled();
	await form.getByLabel("Game command").fill("/sc game.print(1)");
	await form.getByRole("button", {name: "Add parameter"}).click();
	await form.getByLabel("Name of parameter 1").fill("player");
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

test("people are found by username or ID, and listed with both", async ({page}) => {
	await openCommands(page);
	const picture = "<svg xmlns='http://www.w3.org/2000/svg'><rect width='64' height='64' fill='#479dff'/></svg>";
	await page.route("https://cdn.discordapp.com/avatars/**", route => route.fulfill({
		contentType: "image/svg+xml", body: picture,
	}));
	await page.getByRole("button", {name: "Edit /online"}).click();
	const form = page.getByRole("dialog", {name: "Edit /online"});
	const field = form.getByRole("combobox", {name: "Add a person"});
	const options = page.locator(".ant-select-dropdown:visible .ant-select-item-option");
	const add = async (text, option) => {
		await field.fill(text);
		await page.clock.runFor(400);
		await options.filter({hasText: option}).click();
	};
	await field.pressSequentially("ada");
	await page.clock.runFor(400);
	await expect(options).toHaveText(["ada_l · 400000000000000001", "Aadam · 400000000000000002"]);
	expect(await page.evaluate(() => window.peopleAsked)).toEqual(["ada"]);
	// Results for what was typed before cannot be chosen any more.
	await field.fill("bob");
	await expect(options).toHaveCount(0);
	await field.fill("ada");
	await page.clock.runFor(400);
	await options.first().click();
	await field.fill("ada");
	await page.clock.runFor(400);
	await expect(options).toHaveText(["Aadam · 400000000000000002"]);
	await add("400000000000000002", "adam");
	// Only somebody who is there can be added.
	await field.fill("999999999999999999");
	await page.clock.runFor(400);
	await expect(options).toHaveCount(0);
	await expect(page.locator(".ant-select-dropdown:visible")).toContainText("Nobody found");
	await field.fill("");
	const rows = form.getByRole("table", {name: "People who can use it"}).locator("tbody tr");
	await expect(rows).toContainText([
		/400000000000000001.*ada_l/, /400000000000000002.*adam/,
	]);
	// A picture where there is one, and otherwise a letter.
	await expect(rows.first().locator("img"))
		.toHaveAttribute("src", "https://cdn.discordapp.com/avatars/400000000000000001/a1b2.png?size=64");
	await expect(rows.nth(1).locator("img")).toHaveCount(0);
	await page.clock.runFor(1000);
	await rows.first().scrollIntoViewIfNeeded();
	await page.screenshot({path: "dist/commands-people.png"});
	await form.getByRole("button", {name: "Remove 400000000000000002"}).click();
	await expect(rows).toHaveCount(1);
	await form.getByText("Offer “All servers”").click();
	await form.getByRole("button", {name: "Save"}).click();
	await expect(form).toBeHidden();
	expect((await saved(page)).command).toMatchObject({
		people: ["400000000000000001"], allServers: true,
	});
	await expect(page.getByRole("row", {name: /online/})).toContainText("all at once");
});

test("parameters have a name, a type and a hint, and go to the game in their order", async ({page}) => {
	await openCommands(page);
	await page.getByRole("button", {name: "Edit /kick"}).click();
	const form = page.getByRole("dialog", {name: "Edit /kick"});
	const rows = form.getByRole("table", {name: "Parameters"}).locator("tbody tr");
	await expect(rows).toHaveCount(1);
	await expect(form.getByLabel("Hint for parameter 1")).toHaveValue("Who to remove");
	await form.getByLabel("Game command").fill("/jail");
	await form.getByRole("button", {name: "Add parameter"}).click();
	await rows.nth(1).locator(".ant-select").click();
	await page.locator(".ant-select-dropdown:visible").getByText("Number").click();
	// For a moment both have the same name, and no example fits.
	await form.getByLabel("Name of parameter 2").fill("player");
	await expect(form.getByLabel("Example")).toHaveCount(0);
	await form.getByLabel("Name of parameter 2").fill("minutes");
	await form.getByLabel("Hint for parameter 2").fill("How long");
	await expect(form.getByLabel("Example")).toContainText("/kick player:Ada minutes:10");
	await expect(form.getByLabel("Example")).toContainText("/jail Ada 10");
	await page.clock.runFor(1000);
	await page.screenshot({path: "dist/commands-parameters.png"});
	await form.getByRole("button", {name: "Remove parameter 1"}).click();
	await expect(rows).toHaveCount(1);
	await form.getByRole("button", {name: "Save"}).click();
	await expect(form).toBeHidden();
	expect((await saved(page)).command.parameters)
		.toEqual([{name: "minutes", type: "number", description: "How long"}]);
	await expect(page.getByRole("row", {name: /kick/})).toContainText("/jail <minutes>");
});

test("somebody who left the Discord server and a deleted role are marked and can be removed", async ({page}) => {
	await openCommands(page);
	await page.getByRole("button", {name: "Edit /speed"}).click();
	const form = page.getByRole("dialog", {name: "Edit /speed"});
	await expect(form.getByRole("row", {name: /499999999999999999/})).toContainText("No longer on this Discord server");
	await expect(form.getByText("Deleted role")).toBeVisible();
	await form.getByRole("button", {name: "Remove 499999999999999999"}).click();
	await expect(form.getByRole("table", {name: "People who can use it"})).toHaveCount(0);
});

test("without Discord nobody can be added by a guess", async ({page}) => {
	await openCommands(page, "commands-offline");
	await page.getByRole("button", {name: "Edit /online"}).click();
	await expect(page.getByRole("combobox", {name: "Roles that can use it"})).toBeDisabled();
	await page.getByRole("combobox", {name: "Add a person"}).pressSequentially("ada");
	await page.clock.runFor(400);
	await expect(page.locator(".ant-select-dropdown:visible"))
		.toContainText("Discord did not answer. Try again later.");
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
	await dialog.getByLabel("player").fill("Ada /quit");
	await dialog.getByRole("button", {name: "Run now"}).click();
	await expect(dialog.getByRole("alert")).toContainText("player needs the name of a player");
	expect(await sent(page)).toBeUndefined();
	await dialog.getByLabel("player").fill("Ada");
	await expect(dialog).toContainText("The game runs /kick Ada");
	await dialog.getByRole("button", {name: "Run now"}).click();
	await expect(dialog.getByLabel("Reply")).toContainText("Ada (online)");
	expect(await sent(page)).toEqual({instanceId: 1, command: "/kick Ada"});
	await page.clock.runFor(1000);
	await page.screenshot({path: "dist/commands-run.png"});
	await dialog.getByRole("button", {name: "Close"}).last().click();
	await page.getByRole("button", {name: "Run /speed now"}).click();
	const speed = page.getByRole("dialog", {name: "Run /speed now"});
	await speed.getByLabel("speed").fill("5");
	await speed.getByRole("button", {name: "Run now"}).click();
	await expect(speed.getByLabel("Reply")).toBeVisible();
	expect(await sent(page)).toEqual({instanceId: 1, command: "/set-speed 5"});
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
		await page.getByRole("button", {name: "Edit /kick"}).click();
		await expect(page.getByRole("dialog")).toContainText("Moderators");
		await page.clock.runFor(1000);
		for (const field of await page.getByRole("table", {name: "Parameters"}).locator(".ant-input").all()) {
			expect((await field.boundingBox()).width).toBeGreaterThan(60);
		}
		await page.screenshot({path: `dist/commands-form-${width}.png`});
	});
}

test("a command of another tool is replaced only after the admin agrees", async ({page}) => {
	await openCommands(page, "commands-taken");
	await page.getByRole("button", {name: "Edit /online"}).click();
	const form = page.getByRole("dialog", {name: "Edit /online"});
	await form.getByLabel("Description").fill("Who is here");
	await form.getByRole("button", {name: "Save"}).click();
	await expect(form.getByRole("alert")).toContainText("The bot already has /online there: “Status of the shop”");
	// Any change asks again.
	await form.getByLabel("Description").fill("Who plays");
	await expect(form.getByRole("alert")).toHaveCount(0);
	await form.getByRole("button", {name: "Save"}).click();
	await form.getByRole("button", {name: "Replace it"}).click();
	await expect(form).toBeHidden();
	expect(await saved(page)).toMatchObject({name: "online", command: {description: "Who plays"}, replace: true});
});
