import {test, expect} from "@playwright/test";
import {choose, click, openCommands, pick, saved} from "./commands.js";

test("access saves only the selected people and roles with the original command", async ({page}) => {
	const tab = await openCommands(page);
	const picture = "<svg xmlns='http://www.w3.org/2000/svg'><rect width='64' height='64' fill='#479dff'/></svg>";
	await page.route("https://cdn.discordapp.com/avatars/**", route => route.fulfill({
		contentType: "image/svg+xml", body: picture,
	}));
	await click(tab, "Edit access");
	const dialog = page.getByRole("dialog", {name: "Who can use /kick?"});
	const field = dialog.getByLabel("Roles and people");
	await expect(field).toBeFocused();
	await expect(dialog.getByLabel("Description")).toHaveCount(0);
	const search = async text => {
		await field.fill(text);
		await page.clock.runFor(400);
	};
	const ada = dialog.getByRole("checkbox", {name: /@ada_l.*400000000000000001/});
	const adam = dialog.getByRole("checkbox", {name: /@adam.*400000000000000002/});
	await field.pressSequentially("ada");
	await page.clock.runFor(400);
	await expect(ada).toBeVisible();
	await expect(adam).toBeVisible();
	expect(await page.evaluate(() => window.peopleAsked)).toEqual(["ada"]);
	await field.fill("bob");
	await expect(ada).toHaveCount(0);
	await search("ada");
	await ada.check();
	await expect(ada).toBeChecked();
	await search("400000000000000002");
	await adam.check();
	await search("999999999999999999");
	await expect(dialog.getByRole("checkbox")).toHaveCount(0);
	await expect(dialog).toContainText("Nobody found");
	await search("");
	await expect(ada).toBeChecked();
	await expect(adam).toBeChecked();
	await expect(dialog.locator("img")).toHaveAttribute("src",
		"https://cdn.discordapp.com/avatars/400000000000000001/a1b2.png?size=64");
	await expect(dialog.getByText("A", {exact: true})).toBeVisible();
	await adam.click();
	await dialog.getByLabel("Helpers").check();
	await click(dialog, "Save access");
	await expect(dialog).toBeHidden();
	const {expected, command} = await saved(page);
	expect(expected).toMatchObject({run: "/kick", enabled: false, people: [], roles: ["300000000000000001"]});
	expect(command).toEqual({...expected, roles: [...expected.roles, "300000000000000002"],
		people: ["400000000000000001"]});
	await expect(tab.getByText("@ada_l")).toBeVisible();
	await expect(tab.getByText("ID 400000000000000001")).toBeVisible();
	await expect(tab.locator("img")).toHaveCount(1);
});

test("a departed person and deleted role are marked and removable", async ({page}) => {
	const tab = await openCommands(page);
	await pick(page, "speed");
	await expect(tab.getByText("No longer on this Discord server")).toBeVisible();
	await expect(tab).toContainText("Deleted role");
	await click(tab, "Edit access");
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("checkbox", {name: /499999999999999999/}).click();
	await dialog.getByRole("checkbox", {name: /Deleted role/}).click();
	await click(dialog, "Save access");
	await expect(tab.getByText("No one", {exact: true})).toBeVisible();
	expect((await saved(page)).command).toMatchObject({roles: [], people: []});
});

test("discarding a grant alone leaves the saved command untouched", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	const tab = await openCommands(page);
	await click(tab, "Edit access");
	const grant = page.getByRole("switch", {name: "Allow all Discord administrators"});
	await grant.click();
	await expect(grant).toBeChecked();
	await click(page, "Cancel");
	await click(page, "Discard changes");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	expect(await saved(page)).toBeUndefined();
	await click(tab, "Edit access");
	await expect(grant).not.toBeChecked();
});

test("opening access keeps Space on the administrator switch for both grant and revoke", async ({page}) => {
	const tab = await openCommands(page);
	const dialog = page.getByRole("dialog");
	const grant = dialog.getByRole("switch", {name: "Allow all Discord administrators"});
	for (const allow of [true, false]) {
		const before = await saved(page);
		// Finish opening the dialog between keydown and keyup, when a button can lose the press.
		await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
		await tab.getByRole("button", {name: "Edit access"}).press("Enter");
		await expect(grant).toBeEnabled();
		await grant.focus();
		await page.keyboard.down("Space");
		await page.clock.runFor(500);
		await page.keyboard.up("Space");
		await page.clock.resume();
		await expect(grant).toBeFocused();
		await expect(grant).toBeChecked({checked: allow});
		expect(await saved(page)).toEqual(before);
		await click(dialog, "Save access");
		await expect(dialog).toBeHidden();
		const {command, expected} = await saved(page);
		expect(command).toEqual({...expected, allowDiscordAdmins: allow});
	}
});

test("administrator access is separate from enabling the command and stays on its server", async ({page}) => {
	const tab = await openCommands(page);
	const dialog = page.getByRole("dialog");
	const grant = dialog.getByRole("switch", {name: "Allow all Discord administrators"});
	await click(tab, "Edit access");
	await expect(grant).not.toBeChecked();
	await grant.press("Space");
	await dialog.getByLabel("Moderators").uncheck();
	expect(await saved(page)).toBeUndefined();
	await click(dialog, "Save access");
	await expect(dialog).toBeHidden();
	const first = (await saved(page)).command;
	expect(first).toMatchObject({enabled: false, allowDiscordAdmins: true, roles: [], people: []});
	await expect(tab.getByText("Discord admins only")).toBeVisible();
	await tab.getByRole("switch", {name: "Off in Discord"}).click();
	await expect(tab.getByRole("switch", {name: "On in Discord"})).toBeChecked();
	expect((await saved(page)).command).toEqual({...first, enabled: true});

	await click(tab, "Edit access");
	await expect(grant).toBeChecked();
	await choose(page, "Discord server", "Lunar");
	await expect(grant).not.toBeChecked();
	await choose(page, "Discord server", "Solar");
	await expect(grant).toBeChecked();
	await grant.click();
	await click(dialog, "Save access");
	await expect(dialog).toBeHidden();
	expect((await saved(page)).command).toEqual({...first, enabled: true, allowDiscordAdmins: false});
	await expect(tab.getByText("No one", {exact: true})).toBeVisible();
});

test("changing Discord servers clears roles and people, and cancelling asks before losing edits", async ({page}) => {
	await openCommands(page);
	await pick(page, "speed");
	await click(page, "Edit access");
	await choose(page, "Discord server", "Lunar");
	await expect(page.getByRole("dialog").getByRole("checkbox", {checked: true})).toHaveCount(0);
	await click(page, "Cancel");
	await click(page, "Keep editing");
	expect(await saved(page)).toBeUndefined();
	await click(page, "Save access");
	await expect(page.getByRole("dialog")).toBeHidden();
	expect((await saved(page)).command).toMatchObject({guild: "200000000000000001", roles: [], people: []});
});

test("without Discord nobody can be added by a guess", async ({page}) => {
	await openCommands(page, "commands-offline");
	await click(page, "Edit access");
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Discord did not list the roles");
	await expect(dialog.getByRole("switch", {name: "Allow all Discord administrators"})).toBeDisabled();
	await dialog.getByRole("checkbox", {checked: true}).click();
	await expect(dialog.getByRole("checkbox")).toHaveCount(0);
	await dialog.getByLabel("Roles and people").pressSequentially("ada");
	await page.clock.runFor(400);
	await expect(dialog).toContainText("Discord did not answer. Try again later.");
	await expect(dialog.getByRole("checkbox", {checked: false})).toHaveCount(0);
	await click(dialog, "Save access");
	await expect(dialog).toBeHidden();
	expect((await saved(page)).command.roles).toEqual([]);
});

test("missing server and unverified access stay identifiable on a phone", async ({page}) => {
	await page.setViewportSize({width: 390, height: 900});
	const tab = await openCommands(page, "commands-missing");
	await pick(page, "speed");
	await expect(tab).toContainText("Missing server (199999999999999999)");
	await expect(tab).toContainText("399999999999999999");
	await expect(tab).toContainText("499999999999999999");
	await expect(tab).not.toContainText("Deleted role");
	await expect(tab).not.toContainText("No longer on this Discord server");
	await click(tab, "Edit access");
	await expect(page.getByLabel("Roles and people")).toBeFocused();
	await choose(page, "Discord server", "Solar");
	await click(page, "Save access");
	await expect(tab.getByText("No one", {exact: true})).toBeVisible();
	expect((await saved(page)).command).toMatchObject({guild: "100000000000000001", roles: [], people: []});
});

for (const action of ["Edit command", "Edit access", "Turn on"]) {
	test(`${action} asks before replacing another tool's command`, async ({page}) => {
		const tab = await openCommands(page, "commands-taken");
		const save = async () => {
			if (action === "Turn on") { await tab.getByRole("switch").click(); }
			if (action === "Edit command") { await click(tab, "Save command"); }
			if (action === "Edit access") { await click(page, "Save access"); }
		};
		if (action !== "Turn on") {
			await pick(page, "online");
			await click(tab, action);
		}
		if (action === "Edit command") { await tab.getByLabel("Description").fill("Who is here"); }
		if (action === "Edit access") { await page.getByLabel("Helpers").check(); }
		await save();
		const replace = page.getByRole("dialog", {name: /Replace/});
		await expect(replace).toContainText("Status of the shop");
		await expect(replace).toContainText("Discord already lists /");
		await expect(replace).not.toContainText("Another tool");
		expect((await saved(page)).replace).toBe(false);
		await click(replace, "Go back");
		if (action === "Edit command") { await tab.getByLabel("Description").fill("Who plays"); }
		await save();
		await click(replace, "Replace and save");
		await expect(page.getByRole("dialog")).toHaveCount(0);
		const {command, replace: agreed} = await saved(page);
		expect(agreed).toEqual({session: "bot", taken: "Status of the shop", identity: "registration"});
		if (action === "Edit command") { expect(command.description).toBe("Who plays"); }
		if (action === "Edit access") { expect(command.roles).toContain("300000000000000002"); }
		if (action === "Turn on") { expect(command.enabled).toBe(true); }
	});
}

const sent = page => page.evaluate(() => window.sentToGame);

test("Run now asks for the values, runs one line on the chosen server and shows the reply", async ({page}) => {
	await openCommands(page);
	await pick(page, "kick");
	await click(page, "Run…");
	const dialog = page.getByRole("dialog", {name: "Run /kick"});
	await dialog.getByLabel("player").fill("Ada /quit");
	await dialog.getByRole("button", {name: "Run now"}).click();
	await expect(dialog.getByRole("alert")).toContainText("player needs the name of a player");
	expect(await sent(page)).toBeUndefined();
	await dialog.getByLabel("player").fill("Ada");
	await expect(dialog).toContainText("/kick Ada");
	await dialog.getByRole("button", {name: "Run now"}).click();
	await expect(dialog.getByLabel("Reply")).toContainText("Ada (online)");
	expect(await sent(page)).toEqual({instanceId: 1, command: "/kick Ada"});
	await page.clock.runFor(1000);
	await dialog.getByRole("button", {name: "Close"}).last().click();
	await pick(page, "speed");
	await click(page, "Run…");
	const speed = page.getByRole("dialog", {name: "Run /speed"});
	await speed.getByLabel("speed").fill("5");
	await speed.getByRole("button", {name: "Run now"}).click();
	await expect(speed.getByLabel("Reply")).toBeVisible();
	expect(await sent(page)).toEqual({instanceId: 1, command: "/set-speed 5"});
});

test("Run now cannot choose a stopped server, and says that a command without a reply may have run", async ({page}) => {
	await openCommands(page, "commands-refused");
	await pick(page, "online");
	await click(page, "Run…");
	const dialog = page.getByRole("dialog", {name: "Run /online"});
	await dialog.getByRole("combobox", {name: "Instance"}).press("Enter");
	await expect(page.getByRole("option", {name: "Dev Two (not running)"})).toBeDisabled();
	await page.keyboard.press("Escape");
	await dialog.getByRole("button", {name: "Run now"}).click();
	await expect(dialog.getByRole("alert")).toContainText("may or may not have run");
	await expect(dialog.getByRole("alert")).toContainText("Check the game");
	expect((await sent(page)).instanceId).toBe(1);
});

test("Allow all at once affects Discord, but Run only offers individual instances", async ({page}) => {
	const tab = await openCommands(page);
	await pick(page, "online");
	await click(tab, "Edit command");
	await tab.getByRole("switch", {name: "Allow all at once"}).click();
	await expect(tab.getByLabel("Example")).toContainText("server: Dev One");
	await click(tab, "Save command");
	await expect(tab).toContainText("all at once");
	expect((await saved(page)).command.allServers).toBe(true);
	await click(tab, "Run…");
	await page.getByRole("combobox", {name: "Instance"}).press("Enter");
	await expect(page.getByRole("option")).toHaveText(["Dev One", "Dev Two (not running)"]);
});

test("an access retry keeps the choices and preserves a concurrent command edit", async ({page}) => {
	const tab = await openCommands(page, "commands-refused");
	await pick(page, "online");
	await click(tab, "Edit access");
	await page.getByLabel("Helpers").check();
	await click(page, "Save access");
	await expect(page.getByRole("alert")).toContainText("Somebody changed the description");
	await expect(page.getByLabel("Helpers")).toBeChecked();
	expect((await saved(page)).expected.description).toBe("Show who is online");
	await click(page, "Save access");
	await expect(page.getByRole("dialog")).toBeHidden();
	const {command, expected} = await saved(page);
	expect(expected.description).toBe("Changed by Bo");
	expect(command).toEqual({...expected, roles: [...expected.roles, "300000000000000002"]});
});
