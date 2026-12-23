import {test, expect} from "@playwright/test";
import {previewCount, openDashboard} from "./helpers.js";

async function editEvent(page, label) {
	await page.getByRole("combobox", {name: "Event template", exact: true}).press("Enter");
	await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({hasText: label}).click();
	// Flush rc-select's deferred focus return, or it can take focus back while the test types.
	await page.clock.runFor(1);
	return page.getByLabel(`${label} template`, {exact: true});
}

test("the sender fills in the Chat row and stays as typed for an event without it", async ({page}) => {
	await openDashboard(page);
	await page.getByText("Extended preview", {exact: true}).click();
	const chat = await editEvent(page, "Player chat");
	await chat.fill("{user} > {content}");
	const preview = page.getByRole("table", {name: "Discord preview"});
	await expect(preview.getByRole("row", {name: /^Chat /})).toContainText("Ada > Copper");
	const death = await editEvent(page, "Player deaths");
	await expect(page.getByRole("button", {name: /Insert \{user\}/})).toHaveCount(0);
	await death.fill("{user} > {content}");
	await expect(page.getByText("Unknown placeholders appear as typed: {user}")).toBeVisible();
	await expect(preview.getByRole("row", {name: /Player deaths/})).toContainText("{user} > Ada was killed");
	await editEvent(page, "Player chat");
	await expect(page.getByText(/Unknown placeholders appear/)).toHaveCount(0);
	await expect(page.getByRole("button", {name: "Insert {user} in player chat"})).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("instance fields preview in shared, player and status templates without saving", async ({page}) => {
	await openDashboard(page);
	await page.getByText("Extended preview", {exact: true}).click();
	const shared = page.getByLabel("Message template", {exact: true});
	await shared.fill("{instance_version} {instance_port} {instance_whitelist} {instance_modpack} {content}");
	const preview = page.getByRole("table", {name: "Discord preview"});
	await expect(preview.getByRole("row", {name: /Instance status/}))
		.toContainText("2.0.77 34200 Whitelist Only Vanilla Plus");
	await expect(preview.getByRole("row", {name: /Host connections/}))
		.toContainText("Unknown Unknown Unknown Unknown");
	await expect(page.getByText(/Unknown placeholders appear/)).toHaveCount(0);
	const player = await editEvent(page, "Player chat");
	await player.fill("{user} {content}");
	await player.press("Home");
	await page.getByRole("button", {name: "Insert {instance_modpack} in player chat"}).click();
	await expect(player).toHaveValue("{instance_modpack} {user} {content}");
	await expect(preview.getByRole("row", {name: /^Chat /})).toContainText("Vanilla Plus Ada");
	const status = await editEvent(page, "Instance status");
	await status.fill("Join on {instance_port} {content}");
	await expect(preview.getByRole("row", {name: /Instance status/})).toContainText("Join on 34200");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("individual notice templates preview, test and review only the intended drafts", async ({page}) => {
	await openDashboard(page, "provider");
	await page.getByText("Extended preview", {exact: true}).click();
	const preview = page.getByRole("table", {name: "Discord preview"});
	const provider = preview.getByRole("row", {name: /Surface export finished/});
	const original = await provider.textContent();
	const research = await editEvent(page, "Research Complete");
	await page.getByRole("button", {name: "Bold content"}).click();
	await expect(research).toHaveValue("[{instance_name}] **{content}**");
	const row = preview.getByRole("row", {name: /Research Complete/});
	await expect(row.locator("strong")).toContainText("Mining productivity");
	await page.getByRole("button", {name: "Italicize content"}).click();
	await expect(row.locator("em")).toContainText("Mining productivity");
	await expect(provider).toHaveText(original);
	const send = page.getByRole("button", {name: /Send test/});
	await send.click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Research Complete");
	await dialog.getByRole("button", {name: /Send to #chat/}).click();
	await expect.poll(() => page.evaluate(() => window.testNotice?.template)).toBe("[{instance_name}] _{content}_");
	expect(await page.evaluate(() => window.testNotice.kind)).toBe("RESEARCH");
	const join = await editEvent(page, "Player joins");
	await join.fill("Arrivals | {content}");
	await expect(preview.getByRole("row", {name: /Player joins/})).toContainText("Arrivals | Ada joined");
	await expect(preview.getByRole("row", {name: /Player leaves/})).not.toContainText("Arrivals");
	await editEvent(page, "Research Complete");
	await expect(research).toHaveValue("[{instance_name}] _{content}_");
	await page.getByRole("button", {name: "Use message template"}).click();
	await expect(row.locator("em")).toHaveCount(0);
	const save = page.getByRole("button", {name: "Apply"});
	await save.click();
	await expect(dialog).toContainText("Player joins template");
	await expect(dialog).not.toContainText("Research Complete");
	await dialog.getByText("Back to editing").click();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await save.click();
	await dialog.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites))
		.toEqual({"chat_relay.template_player_joins": "Arrivals | {content}"});
});

test("a join template can use the player and count without {content}", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	await openDashboard(page);
	await page.getByText("Extended preview", {exact: true}).click();
	const save = page.getByRole("button", {name: "Apply"});
	const field = await editEvent(page, "Player joins");
	await field.fill("Welcome!");
	await expect(page.getByRole("alert")).toContainText("Include {content}, {user} or {online}.");
	await expect(save).toBeDisabled();
	await field.fill("**{user}** is here");
	await page.getByRole("button", {name: "Insert {online} in player joins"}).click();
	await expect(field).toHaveValue("**{user}** is here {online}");
	await expect(page.getByRole("alert")).toHaveCount(0);
	await expect(page.getByText(/Unknown placeholders/)).toHaveCount(0);
	await expect(page.getByRole("button", {name: "Bold content"})).toBeDisabled();
	const row = page.locator(".cr-current-event");
	await expect(row.locator(".cr-message")).toHaveText("Ada is here 3");
	await expect(row.locator("strong")).toHaveText("Ada");
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

	await page.getByRole("button", {name: /Send test/}).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("button", {name: /Send to #chat/}).click();
	await expect.poll(() => page.evaluate(() => window.testNotice?.template)).toBe("**{user}** is here {online}");
	expect(await page.evaluate(() => window.testNotice.custom)).toBe(true);
	await expect(dialog).toHaveCount(0);

	await editEvent(page, "Player deaths");
	await page.getByLabel("Player deaths template", {exact: true}).fill("{user} {content}");
	await expect(page.getByText(/Unknown placeholders appear as typed: \{user\}/)).toBeVisible();
	await page.getByRole("button", {name: "Use message template"}).click();
	await save.click();
	await dialog.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites))
		.toEqual({"chat_relay.template_player_joins": "**{user}** is here {online}"});
});

test("notification styles preserve underline and recover after a rejected edit", async ({page}) => {
	await openDashboard(page);
	await page.getByText("Extended preview", {exact: true}).click();
	const field = await editEvent(page, "Research Complete");
	const bold = page.getByRole("button", {name: "Bold content"});
	const italic = page.getByRole("button", {name: "Italicize content"});
	const full = "__{content}__".padEnd(200, "a");
	await field.fill(full);
	await bold.click();
	await expect(page.getByText(/exceed the 200-character limit/)).toBeVisible();
	await expect(field).toHaveValue(full);
	await field.press("Control+a");
	await page.keyboard.insertText("__{content}__");
	await bold.click();
	await expect(field).toHaveValue("__**{content}**__");
	await italic.click();
	await expect(field).toHaveValue("__*{content}*__");
	await expect(page.locator(".cr-current-event em")).toContainText("Mining productivity");
	await italic.click();
	await expect(field).toHaveValue("__{content}__");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("an invalid notice stays recoverable when the editor switches on a narrow screen", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	await openDashboard(page);
	await page.getByText("Extended preview", {exact: true}).click();
	const save = page.getByRole("button", {name: "Apply"});
	const field = await editEvent(page, "Host connections");
	await field.fill("{host_name}");
	await editEvent(page, "Player leaves");
	await expect(save).toBeDisabled();
	await expect(page.getByRole("alert")).toContainText("Host connections");
	await editEvent(page, "Host connections");
	await field.press("End");
	await page.getByRole("button", {name: "Insert {content} in host connections"}).click();
	await expect(field).toHaveValue("{host_name} {content}");
	await expect(save).toBeEnabled();
	await expect(page.locator(".cr-current-event")).toContainText("Example host HOST CONNECTED");
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(field).toHaveValue("");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("player chat edits stay separate from notices and persist only on confirmation", async ({page}) => {
	await openDashboard(page, "provider");
	await page.getByText("Extended preview", {exact: true}).click();
	const field = page.getByLabel("Player chat template", {exact: true});
	const save = page.getByRole("button", {name: "Apply"});
	const chat = page.locator(".cr-message").first();
	const notice = page.locator(".cr-message").last();
	const original = await notice.innerText();
	await field.fill("**X** on {host_name} > {content}");
	await field.press("Home");
	await field.press("ArrowRight");
	await field.press("ArrowRight");
	await field.press("Shift+ArrowRight");
	const sender = page.getByRole("button", {name: "Insert {user} in player chat"});
	await sender.click();
	await expect(field).toHaveValue("**{user}** on {host_name} > {content}");
	await expect(chat.locator("strong")).toHaveText("Ada");
	await expect(chat).toContainText("Ada on Example host > Copper is running low");
	await expect(notice).toHaveText(original);
	await sender.click();
	await field.press("!");
	await expect(field).toHaveValue("**{user}!** on {host_name} > {content}");
	await page.getByRole("button", {name: "Use message template"}).click();
	await expect(field).toHaveValue("");
	await expect(chat).toContainText("[Nauvis Hub] Ada: Copper");
	await field.fill("{user}");
	await expect(save).toBeDisabled();
	await page.getByText("Extended preview", {exact: true}).click();
	await expect(page.getByRole("alert")).toContainText("Include {content}");
	await page.getByText("Extended preview", {exact: true}).click();
	await field.press("End");
	await page.keyboard.insertText(" > {content}");
	await save.click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Player chat template");
	await expect(dialog).toContainText("{user} > {content}");
	await dialog.getByText("Back to editing").click();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await save.click();
	await dialog.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites))
		.toEqual({"chat_relay.player_chat_template": "{user} > {content}"});
});

test("a full player chat template rejects an insertion and accepts the next edit on mobile", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	await openDashboard(page);
	await page.getByText("Extended preview", {exact: true}).click();
	const field = page.getByLabel("Player chat template", {exact: true});
	const full = "{content}".padEnd(200, "a");
	await field.fill(full);
	const sender = page.getByRole("button", {name: "Insert {user} in player chat"});
	await sender.click();
	await expect(page.getByText(/exceed the 200-character limit/)).toBeVisible();
	await expect(field).toHaveValue(full);
	await page.getByRole("button", {name: "Use message template"}).click();
	await expect(field).toHaveValue("");
	await expect(page.getByText(/exceed the 200-character limit/)).toHaveCount(0);
	await field.fill("{content}");
	await field.press("Home");
	await sender.click();
	await expect(field).toHaveValue("{user} {content}");
	await expect(page.getByText(/exceed the 200-character limit/)).toHaveCount(0);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	await field.fill(full);
	await sender.click();
	await expect(page.getByText(/exceed the 200-character limit/)).toBeVisible();
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(page.getByText(/exceed the 200-character limit/)).toHaveCount(0);
	await expect(field).toHaveValue("");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("template controls and ping guidance collapse together without losing the draft", async ({page}) => {
	await openDashboard(page);
	const toggle = page.getByText("Extended preview");
	const field = page.getByLabel("Message template");
	const tools = [
		page.getByRole("button", {name: "{content}", exact: true}),
		page.getByRole("button", {name: "{instance_name}", exact: true}),
		page.getByLabel("Timestamp format", {exact: true}),
		page.getByLabel("Ping coordinates", {exact: true}),
		page.getByRole("button", {name: "Reset template"}),
	];
	await expect(field).toBeVisible();
	for (const control of tools) { await expect(control).toHaveCount(0); }
	await toggle.click();
	for (const control of tools) { await expect(control).toBeVisible(); }
	await page.getByText("UTC", {exact: true}).click();
	await page.getByText("Map preview", {exact: true}).click();
	await expect(page.getByText(/Atlas adds a 64/)).toBeVisible();
	await toggle.click();
	for (const control of tools) { await expect(control).toHaveCount(0); }
	await expect(page.getByText(/Atlas adds a 64/)).toHaveCount(0);
	await expect(field).toHaveValue("{utctime} - [{instance_name}] {content}");
	await toggle.click();
	await expect(page.getByRole("radio", {name: "Map preview"})).toBeChecked();
	await expect(page.getByRole("radio", {name: "UTC"})).toBeChecked();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("the preview is mounted only while expanded and bold content renders once for every event", async ({page}) => {
	await openDashboard(page);
	const toggle = page.getByText("Extended preview");
	const lines = page.locator(".cr-message");
	await page.getByLabel("Message template").fill("**{content}**");
	await expect(lines).toHaveCount(0);
	await toggle.click();
	await expect(lines).toHaveCount(previewCount);
	await expect(lines.locator(":scope > strong")).toHaveCount(previewCount);
	await expect(page.getByRole("table", {name: "Discord preview"})).not.toContainText("**");
	await expect(lines.filter({hasText: "💾"}).locator("strong code")).toHaveText("_autosave2.zip");
	await toggle.click();
	await expect(lines).toHaveCount(0);
});

test("invalid drafts block save and test, while clearing restores the default", async ({page}) => {
	await openDashboard(page);
	const field = page.getByLabel("Message template");
	const save = page.getByRole("button", {name: "Apply"});
	await field.fill("{instance_name}");
	await expect(page.getByRole("alert")).toContainText("Include {content}");
	await page.getByText("Extended preview").click();
	const send = page.getByRole("button", {name: /Send test/});
	await expect(page.getByRole("alert")).toContainText("Include {content}");
	await expect(save).toBeDisabled();
	await expect(send).toBeDisabled();
	await field.fill("");
	await expect(send).toBeEnabled();
	await save.click();
	const review = page.getByRole("dialog", {name: "Review 1 change"});
	await expect(review.getByRole("cell").last()).toHaveText("[{instance_name}] {content}");
	await review.getByText("Back to editing").click();
	await field.fill("{content}");
	await expect(save).toBeEnabled();
});

test("saved paired clocks still render and can be replaced with one preset", async ({page}) => {
	await openDashboard(page);
	const field = page.getByLabel("Message template");
	await field.fill("{utctime} UTC - {datetime:R}\n[{instance_name}] {content}");
	await expect(field).toHaveValue("{utctime} UTC - {datetime:R}\n[{instance_name}] {content}");
	await page.getByText("Extended preview").click();
	const lines = page.locator(".cr-message");
	await expect(lines.locator(".cr-timestamp")).toHaveCount(previewCount);
	expect((await lines.allTextContents()).every(line => line.startsWith("08:05 UTC - "))).toBe(true);
	await page.getByText("UTC", {exact: true}).click();
	await expect(field).toHaveValue("{utctime} - [{instance_name}] {content}");
});

test("the time guide edits only the intended clock in a pair", async ({page}) => {
	await openDashboard(page);
	await page.getByText("Extended preview").click();
	const guide = page.getByRole("button", {name: "Timestamp formats and examples"});
	const field = page.getByLabel("Message template");
	await field.fill("{utctime} UTC - {datetime}\n[{instance_name}] {content}");
	await guide.hover();
	await page.getByRole("button", {name: "{utctime:T}", exact: true}).click();
	await expect(field).toHaveValue("{utctime:T} UTC - {datetime}\n[{instance_name}] {content}");
	await guide.focus();
	await page.getByRole("button", {name: "{datetime:R}", exact: true}).click();
	await expect(field).toHaveValue("{utctime:T} UTC - {datetime:R}\n[{instance_name}] {content}");
});
