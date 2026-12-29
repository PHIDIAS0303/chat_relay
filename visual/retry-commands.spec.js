import {test, expect} from "@playwright/test";
import {button, choose, click, openCommands, pick, saved} from "./commands.js";

async function editAudience(page) {
	const tab = await openCommands(page);
	await pick(page, "online");
	await click(tab, "Edit command");
	await click(tab, "Edit access");
	await page.getByLabel("Helpers").check();
	await click(page, "Done");
	await page.evaluate(() => window.changeCommand("online", {roles: []}));
	await click(tab, "Save command");
	await expect(tab.getByRole("alert")).toContainText("replace");
	return tab;
}

for (const action of ["switch", "invalid field", "second refusal"]) {
	test(`a revocation warning survives ${action} until the draft agrees`, async ({page}) => {
		const tab = await editAudience(page);
		if (action === "switch") {
			await tab.getByRole("switch", {name: /in Discord/}).click();
			await expect(tab.getByRole("switch", {name: "Off in Discord"})).toBeVisible();
			expect((await saved(page)).command.roles).toEqual([]);
		} else {
			const invalid = action === "invalid field";
			if (invalid) {
				await tab.getByLabel("Description").fill("");
			} else { await page.evaluate(() => window.changeCommand("online", {servers: [1]})); }
			await click(tab, "Save command");
			if (invalid) {
				await expect(tab.getByRole("alert")).toContainText("Describe");
			} else { await expect(tab.getByLabel("Dev Two")).not.toBeChecked(); }
		}
		const warning = tab.getByRole("alert");
		await expect(warning).toContainText("replace");
		await expect(warning).toContainText("No one");
		await click(tab, "Edit access");
		await page.getByLabel("Helpers").uncheck();
		await page.getByLabel("Moderators").uncheck();
		await click(page, "Done");
		await expect(tab.getByRole("alert")).not.toContainText("replace");
	});
}

test("a failed restore explains the listing and a retry keeps the command off", async ({page}) => {
	const tab = await openCommands(page, "commands-restore-failed");
	await pick(page, "online");
	await click(tab, "Edit command");
	await tab.getByLabel("Description").fill("My description");
	await page.evaluate(() => window.changeCommand("online", {enabled: false}));
	await click(tab, "Save command");
	const alert = tab.getByRole("alert");
	await expect(alert).toContainText("on/off setting");
	await expect(alert).toContainText("Discord may still show your unsaved edit to /online");
	await expect(tab.getByRole("switch", {name: "Off in Discord"})).toBeVisible();
	await click(tab, "Save command");
	const dialog = page.getByRole("dialog", {name: "Replace /online?"});
	await expect(dialog).toContainText("Same description on Discord and in your draft");
	await expect(dialog).not.toContainText("Another tool");
	await expect(dialog.getByText("My description")).toHaveCount(1);
	await click(dialog, "Go back");
	expect((await saved(page)).replace).toBe(false);
	await expect(tab.getByLabel("Description")).toHaveValue("My description");
	await click(tab, "Save command");
	await click(dialog, "Replace and save");
	await expect(tab.getByRole("alert")).toBeHidden();
	expect(await saved(page)).toMatchObject({
		command: {enabled: false, description: "My description"},
		replace: {taken: "My description", session: "bot", identity: "registration"},
	});
});

test("a Discord failure and a concurrent access change are both explained", async ({page}) => {
	const logged = [];
	page.on("console", line => { if (line.type() === "error") { logged.push(line.text()); } });
	const tab = await openCommands(page);
	await click(tab, "Edit command");
	await tab.getByLabel("Description").fill("My change");
	await page.evaluate(() => {
		window.changeCommand("kick", {roles: []});
		window.failCommand = true;
	});
	await click(tab, "Save command");
	const alert = tab.getByRole("alert");
	await expect(alert).toContainText("who can use it");
	await expect(alert).toContainText(/couldn.t save/i);
	await expect(alert).toContainText(/try again/i);
	expect(logged.join("\n")).toContain("Discord did not answer in time");
});

for (const edit of [false, true]) {
	test(`a move says when Discord was not told, from ${edit ? "the editor" : "access"}`, async ({page}) => {
		const tab = await openCommands(page, "commands-offline");
		await pick(page, "online");
		if (edit) { await click(tab, "Edit command"); }
		await click(tab, "Edit access");
		await choose(page, "Discord server", "Lunar");
		await click(page, edit ? "Done" : "Save access");
		if (edit) { await click(tab, "Save command"); }
		await expect(tab.getByRole("status")).toContainText("Discord could not be told");
		await expect(page.getByText(edit ? "/online saved" : "Access saved for /online")).toBeVisible();
	});
}

test("a switch that works after a refusal clears the message in the editor", async ({page}) => {
	const tab = await openCommands(page);
	await pick(page, "online");
	await click(tab, "Edit command");
	await page.evaluate(() => window.changeCommand("online", {servers: [2, 1]}));
	const toggle = tab.getByRole("switch", {name: /in Discord/});
	await toggle.click();
	await expect(tab.getByRole("alert")).toContainText("Try once more.");
	await toggle.click();
	await expect(tab.getByRole("switch", {name: "Off in Discord"})).toBeVisible();
	await expect(tab.getByRole("alert")).toBeHidden();
});

for (const edit of [false, true]) {
	test(`a refusal without a visible change is explained in the ${edit ? "editor" : "summary"}`, async ({page}) => {
		const tab = await openCommands(page);
		await pick(page, "online");
		if (edit) {
			await click(tab, "Edit command");
			await tab.getByLabel("Description").fill("Players here");
		}
		// The same instances in another order.
		await page.evaluate(() => window.changeCommand("online", {servers: [2, 1]}));
		const save = () => (edit ? click(tab, "Save command") : tab.getByRole("switch").first().click());
		await save();
		await expect(tab.getByRole("alert")).toContainText("Somebody saved this command again. Try once more.");
		await save();
		await expect(tab.getByRole("alert")).toBeHidden();
	});
}

test("a deleted command says what comes back with it, and an earlier message goes", async ({page}) => {
	const tab = await openCommands(page);
	await click(tab, "Edit command");
	await tab.getByLabel("Description").fill("My kick");
	const alert = tab.getByRole("alert");
	const remove = () => page.evaluate(() => window.changeCommand("kick", null));
	await remove();
	await click(tab, "Save command");
	await expect(alert).toContainText("Save to add it again, with the access shown here.");
	await page.evaluate(() => window.changeCommand("kick", window.commandSave.expected ?? window.commandSave.command));
	await click(tab, "Save command");
	await expect(alert).toContainText("added");
	await remove();
	await click(tab, "Save command");
	await expect(alert).toContainText("deleted");
	await expect(alert).not.toContainText("added");
});

for (const width of [1040, 390]) {
	test(`the picker stays with a deleted draft until it is saved or discarded at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 900});
		const tab = await openCommands(page);
		const picker = tab.getByLabel("Choose a command");
		const current = tab.getByRole("complementary").locator("[aria-current]");
		await click(tab, "Edit command");
		await tab.getByLabel("Description").fill("My kick");
		await page.evaluate(() => window.changeCommand("kick", null));
		await click(tab, "Save command");
		await expect(tab.getByRole("alert")).toContainText("deleted /kick");
		const deleted = width === 390 ? picker.locator("option:checked") : current;
		await expect(deleted).toHaveText(/\/kick.*Deleted/);
		await expect(deleted).toBeDisabled();
		await page.evaluate(() => { window.commandSave = undefined; });

		if (width === 390) { await picker.press("ArrowDown"); } else { await click(tab, "/online"); }
		await click(page, "Keep editing");
		await expect(deleted).toHaveText(/\/kick.*Deleted/);
		await expect(tab.getByLabel("Description")).toHaveValue("My kick");
		expect(await saved(page)).toBeUndefined();

		if (width === 390) {
			await picker.selectOption("online");
			await click(page, "Discard changes");
			await expect(picker).toHaveValue("online");
			await expect(tab.getByRole("heading", {name: "/online"})).toBeVisible();
			expect(await saved(page)).toBeUndefined();
		} else {
			await click(tab, "Save command");
			await expect(current).toContainText("/kick");
			await expect(current).toBeEnabled();
			await expect(tab.getByText("My kick")).toBeVisible();
			expect(await saved(page)).toMatchObject({name: "kick", expected: null});
		}
	});
}

test("a long picker keeps a deleted command and its replacement in view", async ({page}) => {
	await page.setViewportSize({width: 1040, height: 640});
	const tab = await openCommands(page, "commands-50");
	await pick(page, "test9");
	await click(tab, "Edit command");
	await tab.getByLabel("Description").fill("My test command");
	await page.setViewportSize({width: 390, height: 870});
	await page.evaluate(() => window.changeCommand("test9", null));
	await click(tab, "Save command");
	await expect(tab.getByRole("alert")).toContainText("deleted /test9");
	await page.setViewportSize({width: 1040, height: 640});
	const current = tab.getByRole("complementary").locator("[aria-current]");
	await expect(current).toHaveText(/\/test9.*Deleted/);
	await expect(current).toBeInViewport({ratio: 0.9, timeout: 1500});
	await click(tab, "/online");
	await click(page, "Keep editing");
	await click(tab, "Save command");
	await expect(current).toHaveText("/test9");
	await expect(current).toBeInViewport({ratio: 0.9, timeout: 1500});
});

test("after deletion and recreation the editor can save without restoring stale access", async ({page}) => {
	const tab = await openCommands(page);
	await click(tab, "Edit command");
	await tab.getByLabel("Description").fill("My kick");
	await page.evaluate(() => window.changeCommand("kick", null));
	await click(tab, "Save command");
	await expect(tab.getByRole("alert")).toContainText("deleted");
	await page.evaluate(() => window.changeCommand("kick", {...window.commandSave.expected, roles: []}));
	await click(tab, "Save command");
	await expect(tab.getByRole("alert")).toContainText("added");
	await expect(tab.getByText("No one", {exact: true})).toBeVisible();
	await click(tab, "Save command");
	await expect(tab.getByText("My kick")).toBeVisible();
	expect((await saved(page)).command.roles).toEqual([]);
});

test("a newly taken name needs a different name and never replaces the other command", async ({page}) => {
	const tab = await openCommands(page, "commands-one");
	await click(tab, "Add command");
	await tab.getByLabel("Name in Discord").fill("list");
	await tab.getByLabel("Description").fill("My list");
	await tab.getByLabel("Factorio RCON command").fill("/players");
	await tab.getByLabel("Dev One").check();
	await page.evaluate(() => window.changeCommand("list", {
		enabled: false, allServers: false, guild: "200000000000000001", roles: [], people: [],
		parameters: [], servers: [1], description: "Other list", run: "/list",
	}));
	await click(tab, "Save command");
	await expect(tab.getByRole("alert")).toContainText("another name");
	await tab.getByLabel("Name in Discord").fill("mylist");
	await click(tab, "Save command");
	await expect(tab.getByText("My list")).toBeVisible();
	expect((await saved(page)).expected).toBeNull();
});

test("reselecting the same instances can be cancelled without a discard question", async ({page}) => {
	const tab = await openCommands(page);
	await pick(page, "online");
	await click(tab, "Edit command");
	await tab.getByLabel("Dev One").uncheck();
	await tab.getByLabel("Dev One").check();
	await click(tab, "Cancel");
	await expect(button(tab, "Edit command")).toBeFocused();
});

test("a deleted command leaves focus inside the open access dialog", async ({page}) => {
	const tab = await openCommands(page);
	await click(tab, "Edit access");
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Helpers").check();
	await page.evaluate(() => window.changeCommand("kick", null));
	await click(dialog, "Save access");
	await expect(dialog.getByRole("alert")).toContainText("deleted");
	await expect(page.locator(".cr-command-picker [aria-current]")).toHaveText(/\/kick.*Deleted/);
	await expect(page.locator(".cr-command-stack h2")).toBeHidden();
	await expect.poll(() => dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
	await click(dialog, "Cancel");
	await click(page, "Discard changes");
	await expect(tab.getByRole("heading", {name: "/online"})).toBeVisible();
});

test("a deleted /constructor does not resolve to an inherited command", async ({page}) => {
	const tab = await openCommands(page, "commands-one");
	await click(tab, "Add command");
	await tab.getByLabel("Name in Discord").fill("constructor");
	await tab.getByLabel("Description").fill("List online");
	await tab.getByLabel("Factorio RCON command").fill("/players");
	await tab.getByLabel("Dev One").check();
	await click(tab, "Save command");
	await click(tab, "Edit access");
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Helpers").check();
	await page.evaluate(() => window.changeCommand("constructor", null));
	await click(dialog, "Save access");
	await expect(dialog.getByRole("alert")).toContainText("deleted /constructor");
	await click(dialog, "Save access");
	await expect(tab.getByRole("heading", {name: "/constructor"})).toBeVisible();
	expect(await saved(page)).toMatchObject({name: "constructor", expected: null});
});

test("picking a command from an editor leaves keyboard focus on the picker", async ({page}) => {
	await page.setViewportSize({width: 390, height: 900});
	const tab = await openCommands(page);
	await click(tab, "Edit command");
	const picker = tab.getByLabel("Choose a command");
	await picker.press("ArrowDown");
	await expect(tab.getByRole("heading", {name: "/online"})).toBeVisible();
	await expect(picker).toBeFocused();
});

for (const close of [true, false]) {
	test(close ? "an old reply cannot appear in a reopened Run" : "a reply keeps the original instance name",
		async ({page}) => {
			const tab = await openCommands(page, "commands-late");
			await pick(page, "online");
			await click(tab, "Run…");
			const dialog = page.getByRole("dialog");
			await click(dialog, "Run now");
			await expect.poll(() => page.evaluate(() => Boolean(window.gameReply))).toBe(true);
			if (close) {
				await button(dialog, "Close").last().click();
				await expect(dialog).toBeHidden();
				await click(tab, "Run…");
			} else { await page.evaluate(() => window.moveGame()); }
			await page.evaluate(() => window.gameReply("Old answer"));
			if (close) {
				await expect(button(dialog, "Run now")).toBeEnabled();
				await expect(dialog.getByLabel("Reply")).toHaveCount(0);
			} else {
				await expect(dialog.getByLabel("Reply")).toContainText("Old answer");
				await expect(dialog.getByLabel("Reply")).toContainText("Dev One");
			}
		});
}
