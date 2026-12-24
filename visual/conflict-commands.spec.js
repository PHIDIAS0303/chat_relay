import {test, expect} from "@playwright/test";
import {mergeCommand} from "../web/mergeCommand.ts";
import {choose, click, openCommands, pick, saved} from "./commands.js";

const restricted = {roles: [], enabled: false, servers: [1]};

test("a merge keeps access and instance choices whole and does not mutate the stored version", () => {
	const initial = {
		enabled: true, description: "List players", run: "/players", parameters: [],
		guild: "100000000000000001", roles: ["300000000000000001"], people: [], servers: [1, 2], allServers: false,
	};
	const draft = {...initial, people: ["400000000000000002"], allServers: true};
	const stored = {...initial, ...restricted, guild: "200000000000000001", description: "New description"};
	const {command, replaced} = mergeCommand(initial, draft, Object.freeze(stored));
	expect(command).toEqual({...draft, description: stored.description, enabled: false});
	expect(replaced).toEqual(["who can use it", "the instances"]);
});

for (const timeout of [false, true]) {
	test(`a description edit preserves a revocation after a ${timeout ? "timeout" : "conflict"}`, async ({page}) => {
		const tab = await openCommands(page);
		await pick(page, "online");
		await click(tab, "Edit command");
		await tab.getByLabel("Description").fill("Players here");
		await page.evaluate(({patch, fail}) => {
			window.changeCommand("online", patch);
			window.failCommand = fail;
		}, {patch: restricted, fail: timeout});
		await click(tab, "Save command");
		await expect(tab.getByRole("switch", {name: "Off in Discord"})).toBeVisible();
		await expect(tab.getByText("Discord admins only")).toBeVisible();
		await expect(tab.getByLabel("Dev Two")).not.toBeChecked();
		await expect(tab.getByLabel("Description")).toHaveValue("Players here");
		await tab.getByLabel("Description").fill("Players now");
		const warning = tab.getByRole("alert");
		await expect(warning).toContainText("who can use it");
		await expect(warning).toContainText("instances");
		await expect(warning).toContainText("off");
		await expect(warning).not.toContainText("replace");
		await click(tab, "Save command");
		await expect(tab.getByText("Players now")).toBeVisible();
		const {expected, command} = await saved(page);
		expect(expected).toMatchObject(restricted);
		expect(command).toEqual({...expected, description: "Players now"});
	});
}

test("an access conflict shows the stored audience, switch and instances until the next save", async ({page}) => {
	await page.setViewportSize({width: 390, height: 900});
	const tab = await openCommands(page);
	await pick(page, "online");
	await click(tab, "Edit access");
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Helpers").check();
	await page.evaluate(patch => window.changeCommand("online", patch), {
		...restricted, guild: "200000000000000001", people: ["400000000000000002"],
	});
	await click(dialog, "Save access");
	const warning = dialog.getByRole("alert");
	for (const text of ["who can use it", "replace", "Lunar", "@adam", "Off in Discord", "Dev One"]) {
		await expect(warning).toContainText(text);
	}
	await page.screenshot({path: "dist/build-tab/access-conflict.png"});
	await expect(warning.getByText("@adam")).toBeInViewport();
	await expect(dialog.getByRole("button", {name: "Save access"})).toBeInViewport();
	await dialog.getByLabel("Moderators").uncheck();
	await expect(warning).toContainText("replace");
	await click(dialog, "Save access");
	await expect(dialog).toBeHidden();
	const {command, expected} = await saved(page);
	expect(command).toEqual({...expected, guild: "100000000000000001", roles: ["300000000000000002"], people: []});
	expect(expected).toMatchObject({servers: [1], enabled: false, people: ["400000000000000002"]});
});

test("a conflicting instance change keeps the full local choice and explains the replacement", async ({page}) => {
	const tab = await openCommands(page);
	await pick(page, "online");
	await click(tab, "Edit command");
	await tab.getByLabel("Allow all at once").click();
	await page.evaluate(patch => window.changeCommand("online", patch), restricted);
	await click(tab, "Save command");
	const warning = tab.getByRole("alert");
	await expect(warning).toContainText("replace");
	await expect(warning).toContainText("Dev One");
	await expect(warning).toContainText("Discord admins only");
	await expect(warning).toContainText("Off in Discord");
	await page.screenshot({path: "dist/build-tab/instance-conflict.png"});
	await expect(tab.getByLabel("Dev Two")).toBeChecked();
	await click(tab, "Save command");
	await expect(tab.getByText("Dev One, Dev Two")).toBeVisible();
	expect((await saved(page)).command).toMatchObject({...restricted, servers: [1, 2], allServers: true});
});

test("a switch retry during an edit sends only the switch against the new version", async ({page}) => {
	const tab = await openCommands(page);
	await pick(page, "online");
	await click(tab, "Edit command");
	await tab.getByLabel("Description").fill("Unsaved");
	await page.evaluate(() => window.changeCommand("online", {roles: []}));
	const toggle = tab.getByRole("switch", {name: /in Discord/});
	await toggle.click();
	await expect(tab.getByRole("alert")).toBeVisible();
	await toggle.click();
	await expect(toggle).not.toBeChecked();
	await expect(tab.getByLabel("Description")).toHaveValue("Unsaved");
	const {command, expected} = await saved(page);
	expect(command).toEqual({...expected, enabled: false, roles: [], description: "Show who is online"});
	await click(tab, "Save command");
	await expect(tab.getByText("Unsaved")).toBeVisible();
	expect((await saved(page)).command).toEqual({...command, description: "Unsaved"});
});

for (const action of ["Edit access", "Edit command"]) {
	test(`${action} explains deletion and the next save adds the draft again`, async ({page}) => {
		const tab = await openCommands(page);
		await pick(page, "online");
		await click(tab, action);
		const access = action === "Edit access";
		const save = access ? "Save access" : "Save command";
		if (access) {
			await page.getByLabel("Helpers").check();
		} else { await tab.getByLabel("Description").fill("My players"); }
		await page.evaluate(() => window.changeCommand("online", null));
		await click(page, save);
		const warning = page.getByRole("alert");
		await expect(warning).toContainText("deleted");
		await expect(warning).toContainText("add it again");
		await expect(warning).not.toContainText("replace");
		await click(page, save);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(tab.getByRole("heading", {name: "/online"})).toBeVisible();
		expect((await saved(page)).expected).toBeNull();
		await expect(tab.getByText(access ? /Helpers/ : "My players")).toBeVisible();
	});
}

test("returning to the original Discord server restores its original members and roles", async ({page}) => {
	const tab = await openCommands(page);
	await pick(page, "speed");
	await click(tab, "Edit access");
	const dialog = page.getByRole("dialog");
	await choose(page, "Discord server", "Lunar");
	await expect(dialog.getByRole("checkbox", {checked: true})).toHaveCount(0);
	await dialog.getByRole("combobox", {name: "Discord server"}).press("Enter");
	await page.getByRole("option").first().click();
	await expect(dialog.getByRole("checkbox", {name: /Deleted role/})).toBeChecked();
	await expect(dialog.getByRole("checkbox", {name: /499999999999999999/})).toBeChecked();
	await click(dialog, "Cancel");
	await expect(dialog).toBeHidden();
	expect(await saved(page)).toBeUndefined();
});

test("a switch on the summary explains a conflict and retries with current access", async ({page}) => {
	const tab = await openCommands(page);
	await pick(page, "online");
	await page.evaluate(() => window.changeCommand("online", {roles: []}));
	await tab.getByRole("switch").click();
	await expect(tab.getByRole("alert")).toContainText("who can use it");
	await tab.getByRole("switch").click();
	await expect(tab.getByRole("switch")).not.toBeChecked();
	expect((await saved(page)).command.roles).toEqual([]);
});

test("a revised parameter list is kept together and compared again after another refusal", async ({page}) => {
	const tab = await openCommands(page);
	await click(tab, "Edit command");
	await tab.getByLabel("Hint for parameter 1").fill("My hint");
	await page.evaluate(() => window.changeCommand("kick", {
		parameters: [{name: "target", type: "text", description: "New hint"}],
	}));
	await click(tab, "Save command");
	await expect(tab.getByRole("alert")).toContainText("parameters");
	await expect(tab.getByRole("alert")).toContainText("replace");
	await page.evaluate(() => window.changeCommand("kick", {run: "/remove"}));
	await click(tab, "Save command");
	await expect(tab.getByLabel("Factorio RCON command")).toHaveValue("/remove");
	await expect(tab.getByLabel("Name of parameter 1")).toHaveValue("player");
	await expect(tab.getByLabel("Hint for parameter 1")).toHaveValue("My hint");
	await click(tab, "Save command");
	await expect(tab.getByLabel("Description")).toBeHidden();
	expect((await saved(page)).command.parameters).toEqual([{name: "player", type: "player", description: "My hint"}]);
});
