import {test, expect} from "@playwright/test";
import {openDashboard} from "./helpers.js";
import {button, choose, click, openCommands, pick, saved} from "./commands.js";

test("answers come first, and returning to the tab keeps the chosen command", async ({page}) => {
	const tab = await openCommands(page);
	await expect(tab.getByRole("heading", {name: "/kick"})).toBeVisible();
	await expect(tab.getByRole("complementary").getByRole("button")).toHaveText([
		"Add command", /\/kick\s*Off/, "/online", "/speed",
	]);
	await expect(tab.getByRole("textbox")).toHaveCount(0);
	for (const text of ["Remove a player", "Solar", "Moderators", "Access when on"]) {
		await expect(tab.getByText(text)).toBeVisible();
	}
	await pick(page, "online");
	await expect(tab.getByText("Dev One, Dev Two")).toBeVisible();
	await expect(tab.getByText("People choose one instance in Discord.")).toBeVisible();
	await page.getByRole("tab", {name: "Settings"}).click();
	await page.getByRole("tab", {name: "Commands"}).click();
	await expect(tab.getByRole("heading", {name: "/online"})).toBeVisible();
});

test("an admin adds a command, turns it off and deletes it", async ({page}) => {
	await openCommands(page);
	await page.getByRole("button", {name: "Add command"}).click();
	const form = page.getByRole("tabpanel", {name: "Commands"});
	const enabled = form.getByRole("switch", {name: /in Discord/});
	await expect(enabled).not.toBeChecked();
	await enabled.press("Space");
	await expect(enabled).toBeChecked();
	await form.getByLabel("Name in Discord").fill("/warn");
	await form.getByLabel("Description").fill("Remove a player");
	await form.getByLabel("Factorio RCON command").fill("/warn");
	await form.getByRole("button", {name: "Add parameter"}).click();
	await form.getByLabel("Name of parameter 1").fill("player");
	await form.getByLabel("Dev One").check();
	await click(form, "Edit access");
	await choose(page, "Discord server", "Lunar");
	await expect(page.getByRole("switch", {name: "Allow all Discord administrators"})).not.toBeChecked();
	await page.getByLabel("Moderators").check();
	await click(page, "Done");
	expect(await saved(page)).toBeUndefined();
	await click(form, "Save command");
	await expect(form.getByLabel("Description")).toBeHidden();
	const command = {
		enabled: true, allowDiscordAdmins: false, allServers: false, description: "Remove a player", run: "/warn",
		servers: [1],
		parameters: [{name: "player", type: "player", description: ""}],
		guild: "200000000000000001", roles: ["300000000000000001"], people: [],
	};
	expect(await saved(page)).toEqual({name: "warn", command, expected: null, replace: false});
	await expect(form.getByText("Moderators")).toBeVisible();
	await form.getByRole("switch").click();
	await expect(form.getByRole("switch")).not.toBeChecked();
	expect(await saved(page)).toEqual({
		name: "warn", command: {...command, enabled: false}, expected: command, replace: false,
	});
	await click(form, "Delete…");
	await click(page.getByRole("dialog"), "Delete");
	await expect(form.getByText("/warn")).toHaveCount(0);
});

test("a command that cannot work is refused before it is sent, and a refusal keeps the draft", async ({page}) => {
	await openCommands(page, "commands-refused");
	await pick(page, "online");
	await click(page, "Edit command");
	const form = page.getByRole("tabpanel", {name: "Commands"});
	await expect(form.getByLabel("Name in Discord")).toHaveCount(0);
	await form.getByLabel("Factorio RCON command").fill("/sc game.print(1)");
	await form.getByRole("button", {name: "Add parameter"}).click();
	await form.getByLabel("Name of parameter 1").fill("player");
	await click(form, "Save command");
	await expect(form.getByRole("alert")).toContainText("Lua");
	expect(await saved(page)).toBeUndefined();
	await form.getByLabel("Factorio RCON command").fill("/players");
	await click(form, "Save command");
	await expect(form.getByRole("alert")).toContainText("Somebody changed the description");
	await expect(form.getByLabel("Description")).toHaveValue("Changed by Bo");
	expect((await saved(page)).expected.description).toBe("Show who is online");
	await expect(form.getByLabel("Factorio RCON command")).toHaveValue("/players");
	await click(form, "Save command");
	await expect(form.getByLabel("Description")).toBeHidden();
	expect((await saved(page)).expected.description).toBe("Changed by Bo");
});

test("parameters have a name, a type and a hint, and go to the game in their order", async ({page}) => {
	await openCommands(page);
	await pick(page, "kick");
	await click(page, "Edit command");
	const form = page.getByRole("tabpanel", {name: "Commands"});
	const rows = form.getByLabel(/Name of parameter/);
	await expect(rows).toHaveCount(1);
	await expect(form.getByLabel("Hint for parameter 1")).toHaveValue("Who to remove");
	await form.getByLabel("Factorio RCON command").fill("/jail");
	await form.getByRole("button", {name: "Add parameter"}).click();
	await choose(page, "Type of parameter 2", "Number");
	// For a moment both have the same name, and no example fits.
	await form.getByLabel("Name of parameter 2").fill("player");
	await expect(form.getByLabel("Example")).toHaveCount(0);
	await form.getByLabel("Name of parameter 2").fill("minutes");
	await form.getByLabel("Hint for parameter 2").fill("How long");
	await expect(form.getByLabel("Example")).toContainText("/kick player: Ada minutes: 10");
	await expect(form.getByLabel("Example")).toContainText("/jail Ada 10");
	await click(form, "Move up parameter 2");
	await expect(form.getByLabel("Example")).toContainText("/jail 10 Ada");
	await click(form, "Remove parameter 2");
	await expect(rows).toHaveCount(1);
	await click(form, "Save command");
	await expect(form.getByLabel("Description")).toBeHidden();
	expect((await saved(page)).command.parameters)
		.toEqual([{name: "minutes", type: "number", description: "How long"}]);
	await click(form, "Run…");
	await expect(page.getByRole("dialog")).toContainText("/jail <minutes>");
});

test("a new command cannot take the name of another one", async ({page}) => {
	await openCommands(page);
	await page.getByRole("button", {name: "Add command"}).click();
	const form = page.getByRole("tabpanel", {name: "Commands"});
	await form.getByLabel("Name in Discord").fill("online");
	await form.getByLabel("Description").fill("Mine");
	await form.getByLabel("Factorio RCON command").fill("/players");
	await form.getByLabel("Dev One").check();
	await click(form, "Edit access");
	await choose(page, "Discord server", "Lunar");
	await page.getByLabel("Moderators").check();
	await click(page, "Done");
	expect(await saved(page)).toBeUndefined();
	await click(form, "Save command");
	await expect(form.getByRole("alert")).toContainText("/online exists already");
	expect(await saved(page)).toBeUndefined();
});

test("a deleted command that Discord still shows is explained", async ({page}) => {
	await openCommands(page, "commands-offline");
	await pick(page, "online");
	await click(page, "Delete…");
	await click(page.getByRole("dialog"), "Delete");
	const tab = page.getByRole("tabpanel", {name: "Commands"});
	await expect(tab.getByRole("status")).toContainText("Discord could not be told");
	await expect(tab.getByText("/online")).toHaveCount(0);
});

test("without Send RCON the commands are read only, and without the permission there is no tab", async ({page}) => {
	const tab = await openCommands(page, "commands-reader");
	await expect(tab.getByRole("switch")).toBeDisabled();
	for (const label of ["Add command", "Run…", "Delete…", "Edit access", "Edit command"]) {
		await expect(button(tab, label)).toBeDisabled();
	}
	await openDashboard(page);
	await expect(page.getByRole("tab", {name: "Templates"})).toBeVisible();
	await expect(page.getByRole("tab", {name: "Commands"})).toHaveCount(0);
	await page.goto("/?tab=commands");
	await expect(page.getByRole("tab", {name: "Settings"})).toHaveAttribute("aria-selected", "true");
});

test("the online example starts off with nobody selected and needs an explicit instance", async ({page}) => {
	const tab = await openCommands(page, "commands-empty");
	await click(tab, "Add command");
	await click(tab, "Show who is online");
	await expect(tab.getByText("No one", {exact: true})).toBeVisible();
	await expect(tab.getByRole("switch", {name: "Off in Discord"})).not.toBeChecked();
	await expect(tab.getByLabel("Dev One")).not.toBeChecked();
	await click(tab, "Save command");
	await expect(tab.getByRole("alert")).toContainText("instance");
	await expect(tab.getByLabel("Dev One")).toBeFocused();
	expect(await saved(page)).toBeUndefined();
	await tab.getByLabel("Dev One").check();
	await click(tab, "Save command");
	await expect(tab.getByRole("alert")).toContainText("Choose a Discord server");
	expect(await saved(page)).toBeUndefined();
	await click(tab, "Edit access");
	await choose(page, "Discord server", "Lunar");
	await click(page, "Done");
	await click(tab, "Save command");
	await expect(tab.getByRole("heading", {name: "/online"})).toBeVisible();
	expect((await saved(page)).command).toMatchObject({
		run: "/players online", roles: [], people: [], servers: [1], enabled: false, allowDiscordAdmins: false,
	});
	await expect(tab.getByRole("switch", {name: "Off in Discord"})).not.toBeChecked();
	await expect(tab.getByText("No one", {exact: true})).toBeVisible();
});

test("a bad name returns focus to the field and can be corrected with the keyboard", async ({page}) => {
	const tab = await openCommands(page, "commands-one");
	await click(tab, "Add command");
	await expect(tab.getByText("Lunar")).toBeVisible();
	const name = tab.getByLabel("Name in Discord");
	await name.fill("/teSt");
	await tab.getByLabel("Description").fill("Try it");
	await tab.getByLabel("Factorio RCON command").fill("/time");
	await tab.getByLabel("Dev One").check();
	await click(tab, "Save command");
	await expect(name).toBeFocused();
	await click(tab, "Save command");
	await expect(name).toBeFocused();
	expect(await saved(page)).toBeUndefined();
	await name.press("Home");
	await name.press("ArrowRight");
	await name.press("ArrowRight");
	await name.press("Delete");
	await name.press("s");
	await click(tab, "Save command");
	await expect(tab.getByRole("heading", {name: "/test"})).toBeVisible();
});

for (const width of [1040, 390]) {
	test(`selection and editing fit at ${width}px, and leaving a draft asks first`, async ({page}) => {
		await page.setViewportSize({width, height: 900});
		const tab = await openCommands(page);
		const compact = tab.getByLabel("Choose a command");
		await expect(compact).toBeVisible({visible: width === 390});
		await expect(tab.getByRole("complementary")).toBeVisible({visible: width === 1040});
		const fits = async () => {
			await page.clock.runFor(500);
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		};
		await pick(page, "online");
		await pick(page, "kick");
		await fits();
		await click(tab, "Edit command");
		await expect(tab.getByText("Moderators")).toBeVisible();
		for (const label of ["Name of parameter 1", "Hint for parameter 1"]) {
			expect((await tab.getByLabel(label).boundingBox()).width).toBeGreaterThan(60);
		}
		await fits();
		await tab.getByLabel("Description").fill("Unsaved");
		if (width === 390) { await compact.selectOption("online"); } else { await click(tab, "/online"); }
		await click(page, "Keep editing");
		await expect(tab.getByLabel("Description")).toHaveValue("Unsaved");
		await page.getByRole("tab", {name: "Settings"}).click();
		await click(page, "Keep editing");
		await click(tab, "Cancel");
		await click(page, "Discard changes");
		await expect(tab.getByText("Remove a player")).toBeVisible();
		expect(await saved(page)).toBeUndefined();
	});
}

for (const count of [10, 11, 44, 45, 50]) {
	test(`at ${count} commands the picker shows only relevant controls`, async ({page}) => {
		const tab = await openCommands(page, `commands-${count}`);
		const counter = tab.getByRole("complementary").getByText(`${count} of 50 commands`);
		await expect(counter).toBeVisible({visible: count >= 45});
		await expect(button(tab, "Add command")).toBeEnabled({enabled: count < 50});
		const search = tab.getByLabel("Search commands");
		await expect(search).toBeVisible({visible: count > 10});
		if (count > 10) {
			await search.fill("game speed");
			await search.press("Enter");
			await expect(tab.getByRole("heading", {name: "/speed"})).toBeVisible();
		}
	});
}

test("Back asks before leaving, and a toggle never writes the other draft fields", async ({page}) => {
	const tab = await openCommands(page);
	await click(tab, "Edit command");
	await tab.getByLabel("Description").fill("Unsaved");
	await tab.getByRole("switch", {name: "Off in Discord"}).click();
	await expect(tab.getByRole("switch", {name: "On in Discord"})).toBeChecked();
	const {command, expected} = await saved(page);
	expect(command).toEqual({...expected, description: "Remove a player", enabled: true});
	await page.evaluate(() => history.back());
	await click(page, "Keep editing");
	await expect(tab.getByLabel("Description")).toHaveValue("Unsaved");
	await page.evaluate(() => history.back());
	await click(page, "Discard changes");
	await expect(page.getByRole("tab", {name: "Settings"})).toHaveAttribute("aria-selected", "true");
});
