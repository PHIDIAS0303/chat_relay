import {test, expect} from "@playwright/test";
import {encodeOverride} from "../lib/templateMode.ts";
import {editEvent, previewCount, openDashboard, openTemplates, previewAll, pluginToggle} from "./helpers.js";

for (const width of [1040, 390]) {
	test(`optional fields keep the draft visible and show old-host fallback at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 900});
		await openDashboard(page);
		await openTemplates(page);
		const card = page.locator(".cr-preview-card");
		const chat = await editEvent(page, "Player chat");
		await chat.fill("{user}");
		await expect(page.getByRole("alert")).toContainText("Include {content} or {message}.");
		await chat.fill("Said {message}");
		await expect(card).toContainText("Said Copper is running low");
		await expect(card).not.toContainText("Ada");
		const kick = await editEvent(page, "Player kicks");
		await kick.fill("Removed {user} [{reason}]");
		await expect(card).toContainText("Removed Ada [Spamming]");
		await expect(card.getByRole("group", {name: "No reason"})).toContainText("Removed Ada []");
		await expect(card.getByRole("group", {name: "Older host"})).toContainText("Ada was kicked. Reason: Spamming");
		await kick.fill("{action}");
		await expect(card.getByRole("group")).toHaveCount(0);
		const research = await editEvent(page, "Research Complete");
		await expect(page.getByRole("button", {name: /Insert \{technology\}/})).toHaveCount(0);
		await research.fill("{technology} / {technology_name} [{technology_level}]");
		await expect(card).toContainText("Mining productivity 6 / Mining productivity [6]");
		await expect(card.getByRole("group", {name: "No level"})).toContainText("Automation 2 / Automation 2 []");
		await expect(page.getByText(/Unknown placeholders appear/)).toHaveCount(0);
		await expect.poll(() => page.evaluate(() => window.controllerWrites ?? {})).toEqual({});
	});
}

test("the sender fills in the Chat row and stays as typed for an event without it", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await previewAll(page);
	const chat = await editEvent(page, "Player chat");
	await chat.fill("{user} > {content}");
	const preview = page.getByRole("table", {name: "Discord preview"});
	await expect(preview.getByRole("row", {name: /^Chat /})).toContainText("Ada > Copper");
	const death = await editEvent(page, "Autosaves");
	await expect(page.getByRole("button", {name: /Insert \{user\}/})).toHaveCount(0);
	await death.fill("{user} > {content}");
	await expect(page.getByText("Unknown placeholders appear as typed: {user}")).toBeVisible();
	await expect(preview.getByRole("row", {name: /Autosaves/})).toContainText("{user} >");
	await editEvent(page, "Player chat");
	await expect(page.getByText(/Unknown placeholders appear/)).toHaveCount(0);
	await expect(page.getByRole("button", {name: "Insert {user} in player chat"})).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("instance fields preview in shared, player and status templates without saving", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await previewAll(page);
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
	await page.getByRole("button", {name: /More variables/}).click();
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
	await openTemplates(page);
	await previewAll(page);
	const preview = page.getByRole("table", {name: "Discord preview"});
	const provider = preview.getByRole("row", {name: /Surface export finished/});
	const original = await provider.textContent();
	const research = await editEvent(page, "Research Complete");
	await page.getByRole("button", {name: "Bold content"}).click();
	await expect(research).toHaveValue("**{research} has been researched**");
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
	await expect.poll(() => page.evaluate(() => window.testNotice?.template))
		.toBe("_**{research} has been researched**_");
	expect(await page.evaluate(() => window.testNotice.layout)).toBe("[{instance_name}] {content}");
	expect(await page.evaluate(() => window.testNotice.kind)).toBe("RESEARCH");
	const join = await editEvent(page, "Player joins");
	await join.fill("Arrivals | {content}");
	await expect(preview.getByRole("row", {name: /Player joins/})).toContainText("Arrivals | Ada joined");
	await expect(preview.getByRole("row", {name: /Player leaves/})).not.toContainText("Arrivals");
	await editEvent(page, "Research Complete");
	await expect(research).toHaveValue("_**{research} has been researched**_");
	await page.getByRole("button", {name: "Restore default"}).click();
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
		.toEqual({"chat_relay.template_player_joins": encodeOverride("Arrivals | {content}", true)});
});

test("a join template can use the player and count without {content}", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	await openDashboard(page);
	await openTemplates(page);
	await previewAll(page);
	const save = page.getByRole("button", {name: "Apply"});
	const field = await editEvent(page, "Player joins");
	await field.fill("Welcome!");
	await expect(page.getByRole("alert")).toContainText("Include {content}, {user}, {online} or {action}.");
	await expect(save).toBeDisabled();
	await field.fill("**{user}** is here");
	await page.getByRole("button", {name: "Insert {online} in player joins"}).click();
	await expect(field).toHaveValue("**{user}** is here {online}");
	await expect(page.getByRole("alert")).toHaveCount(0);
	await expect(page.getByText(/Unknown placeholders/)).toHaveCount(0);
	await page.getByRole("switch", {name: "Use shared layout"}).click();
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

	await editEvent(page, "Autosaves");
	await page.getByLabel("Autosaves template", {exact: true}).fill("{user} {content}");
	await expect(page.getByText(/Unknown placeholders appear as typed: \{user\}/)).toBeVisible();
	await page.getByRole("button", {name: "Restore default"}).click();
	await save.click();
	await dialog.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites))
		.toEqual({"chat_relay.template_player_joins": "**{user}** is here {online}"});
});

test("notification styles preserve underline and recover after a rejected edit", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await previewAll(page);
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
	await openTemplates(page);
	await previewAll(page);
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
	await expect(field).toHaveValue("**HOST {status}**");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("player chat edits stay separate from notices and persist only on confirmation", async ({page}) => {
	await openDashboard(page, "provider");
	await openTemplates(page);
	await previewAll(page);
	const field = await editEvent(page, "Player chat");
	const save = page.getByRole("button", {name: "Apply"});
	const chat = page.locator(".cr-message").first();
	const notice = page.locator("table .cr-message").last();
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
	await expect(field).toHaveValue("!on {host_name} > {content}");
	await page.getByRole("button", {name: "Restore default"}).click();
	await expect(field).toHaveValue("**`{user}`**: {content}");
	await expect(chat).toContainText("[Nauvis Hub] Ada: Copper");
	await field.fill("{user}");
	await expect(save).toBeDisabled();
	await expect(page.getByRole("alert")).toContainText("Include {content}");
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
		.toEqual({"chat_relay.player_chat_template": encodeOverride("{user} > {content}", true)});
});

test("a full player chat template rejects an insertion and accepts the next edit on mobile", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	await openDashboard(page);
	await openTemplates(page);
	await previewAll(page);
	const field = await editEvent(page, "Player chat");
	const full = "{content}".padEnd(200, "a");
	await field.fill(full);
	const sender = page.getByRole("button", {name: "Insert {user} in player chat"});
	await sender.click();
	await expect(page.getByText(/exceed the 200-character limit/)).toBeVisible();
	await expect(field).toHaveValue(full);
	await page.getByRole("button", {name: "Restore default"}).click();
	await expect(field).toHaveValue("**`{user}`**: {content}");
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
	await expect(field).toHaveValue("**`{user}`**: {content}");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("template controls and ping guidance stay in their tab without losing the draft", async ({page}) => {
	await openDashboard(page);
	const tools = [
		page.getByRole("button", {name: "{content}", exact: true}),
		page.getByRole("button", {name: "{instance_name}", exact: true}),
		page.getByLabel("Timestamp format", {exact: true}),

		page.getByRole("button", {name: "Reset layout"}),
	];
	for (const control of tools) { await expect(control).toHaveCount(0); }
	await openTemplates(page);
	await previewAll(page);
	const field = page.getByLabel("Message template");
	await expect(field).toBeVisible();
	for (const control of tools) { await expect(control).toBeVisible(); }
	await page.getByText("UTC", {exact: true}).click();
	await editEvent(page, "Player chat");
	await page.getByText("Coordinates", {exact: true}).click();
	const maps = page.getByRole("img", {name: /Sample Atlas/});
	await expect(maps).toHaveCount(2);
	await page.getByRole("tab", {name: "Settings"}).click();
	for (const control of tools) { await expect(control).toBeHidden(); }
	await expect(maps).toHaveCount(0);
	await openTemplates(page);
	await expect(page.getByRole("radio", {name: "Coordinates"})).toBeChecked();
	await editEvent(page, "Shared layout");
	await expect(field).toHaveValue("{utctime} - [{instance_name}] {content}");
	await expect(page.getByRole("radio", {name: "UTC"})).toBeChecked();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("the preview is mounted only once opened and bold content renders once for every event", async ({page}) => {
	await openDashboard(page);
	const lines = page.locator("table .cr-message");
	await expect(lines).toHaveCount(0);
	await openTemplates(page);
	await previewAll(page);
	await page.getByLabel("Message template").fill("**{content}**");
	await expect(lines).toHaveCount(previewCount);
	await expect(lines.locator(":scope > strong")).toHaveCount(previewCount);
	await expect(page.getByRole("table", {name: "Discord preview"})).not.toContainText("**");
	await expect(lines.filter({hasText: "Autosave complete ·"}).locator("strong code")).toHaveText("_autosave2.zip");
});

test("invalid drafts block save and test, while clearing restores the default", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await previewAll(page);
	const field = page.getByLabel("Message template");
	const save = page.getByRole("button", {name: "Apply"});
	await field.fill("{instance_name}");
	await expect(page.getByRole("alert")).toContainText("Include {content}");
	const send = page.getByRole("button", {name: /Send test/});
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
	await openTemplates(page);
	await previewAll(page);
	const field = page.getByLabel("Message template");
	await field.fill("{utctime} UTC - {datetime:R}\n[{instance_name}] {content}");
	await expect(field).toHaveValue("{utctime} UTC - {datetime:R}\n[{instance_name}] {content}");
	const lines = page.locator("table .cr-message");
	await expect(lines.locator(".cr-timestamp")).toHaveCount(previewCount);
	expect((await lines.allTextContents()).every(line => line.startsWith("08:05 UTC - "))).toBe(true);
	await page.getByText("UTC", {exact: true}).click();
	await expect(field).toHaveValue("{utctime} - [{instance_name}] {content}");
});

test("the time guide edits only the intended clock in a pair", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await previewAll(page);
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

for (const width of [1040, 390]) {
	test(`template body, full message and inheritance stay distinct at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 844});
		await openDashboard(page);
		await page.getByRole("button", {name: "Edit Player joins template"}).click();
		await expect(page).toHaveURL(/event=JOIN/);
		const field = page.getByLabel("Player joins template", {exact: true});
		const toggle = page.getByRole("switch", {name: "Use shared layout"});
		const sample = page.locator(".cr-preview-card .cr-message");
		await expect(toggle).toBeChecked();
		await expect(toggle).toBeEnabled();
		await field.fill("Welcome {user}");
		await field.press("Control+Shift+ArrowLeft");
		await expect(sample).toHaveText("[Nauvis Hub] Welcome Ada");
		await toggle.click();
		await expect(sample).toHaveText("Welcome Ada");
		await expect(field).toHaveValue("Welcome {user}");
		await page.getByRole("button", {name: "Edit layout"}).press("Enter");
		await expect(page.getByLabel("Message template", {exact: true})).toBeFocused();
		await page.getByLabel("Message template", {exact: true}).fill("New layout | {content}");
		await expect(sample).toContainText("New layout | Ada joined");
		await previewAll(page);
		await expect(page.getByRole("row", {name: /Player joins/})).not.toContainText("New layout");
		await page.getByRole("button", {name: "Back to event"}).press("Enter");
		await expect(field).toBeFocused();
		await expect(toggle).not.toBeChecked();
		await expect(sample).toHaveText("Welcome Ada");
		await toggle.click();
		await expect(sample).toHaveText("New layout | Welcome Ada");
		await page.getByRole("button", {name: "Restore default"}).click();
		await expect(field).toHaveValue("**`{user}`** {action} · {online} online");
		await expect(toggle).toBeEnabled();
		await expect(sample).toContainText("New layout | Ada joined");
		await page.getByRole("button", {name: "Revert"}).click();
		await expect(sample).toContainText("[Nauvis Hub] Ada joined");
		expect(await page.evaluate(() => window.testNotice ?? window.controllerWrites)).toBeUndefined();
	});
}

test("search finds transfer variables and allows styling a selection without sending", async ({page}) => {
	await openDashboard(page);
	const detection = page.getByRole("switch", {name: "Detect transfers and reconnects"});
	await expect(detection).toBeChecked();
	await detection.click();
	await openTemplates(page);
	await page.getByRole("searchbox", {name: "Search templates"}).fill("{from_instance}");
	await page.getByRole("searchbox", {name: "Search templates"}).press("Enter");
	await expect(page).toHaveURL(/event=TRANSFER/);
	const field = page.getByLabel("Player transfer template", {exact: true});
	await field.fill("{user}");
	await field.press("Control+a");
	await page.getByRole("button", {name: "Bold content"}).click();
	await expect(field).toHaveValue("**{user}**");
	await page.getByRole("button", {name: /Insert \{from_instance\}/}).click();
	await page.getByRole("button", {name: /Insert \{to_instance\}/}).click();
	await expect(page.locator(".cr-preview-card")).toContainText("Ada");
	await expect(page.getByRole("button", {name: /Send test/})).toHaveCount(0);
	await editEvent(page, "Player reconnect");
	await expect(page.getByRole("button", {name: /Insert \{from_instance\}/})).toHaveCount(0);
	await expect(page.getByRole("button", {name: /Send test/})).toHaveCount(0);
	await page.goBack();
	await expect(field).toHaveValue("**{user}**{from_instance} {to_instance}");
	await page.getByRole("button", {name: "Revert"}).click();
	await page.getByRole("tab", {name: "Settings"}).click();
	await expect(detection).toBeChecked();
	expect(await page.evaluate(() => window.testNotice ?? window.controllerWrites)).toBeUndefined();
});

test("search opens a template by its variable and a selection can be styled without sending", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await page.getByRole("searchbox", {name: "Search templates"}).fill("{cause}");
	await page.getByRole("searchbox", {name: "Search templates"}).press("Enter");
	await expect(page).toHaveURL(/event=DEATH/);
	const field = page.getByLabel("Player deaths template", {exact: true});
	const bold = page.getByRole("button", {name: "Bold content"});
	const italic = page.getByRole("button", {name: "Italicize content"});
	await field.fill("{user} by {cause}");
	await field.press("Control+a");
	await bold.click();
	await expect(field).toHaveValue("**{user} by {cause}**");
	await field.fill("**{user}** died from **{cause}**");
	await bold.click();
	await expect(field).toHaveValue("**{user} died from {cause}**");
	await expect(page.locator(".cr-preview-card strong")).toHaveText("Ada died from a big biter");
	await field.fill("*** {user} ***");
	await bold.click();
	await expect(field).toHaveValue("*** {user} ***");
	await expect(page.getByText(/would end the style early/)).toBeVisible();
	await field.fill("__{user}__");
	await italic.click();
	await expect(field).toHaveValue("*__{user}__*");
	await editEvent(page, "Achievements");
	await page.goBack();
	await expect(field).toHaveValue("*__{user}__*");
	await expect(page.locator(".cr-preview-card")).toContainText("Ada");
	expect(await page.evaluate(() => window.testNotice ?? window.controllerWrites)).toBeUndefined();
});

test("a saved full message stays full while it is retyped, until the change is reverted or saved", async ({page}) => {
	await openDashboard(page);
	await page.getByRole("button", {name: "Edit Player joins template"}).click();
	const field = page.getByLabel("Player joins template", {exact: true});
	const toggle = page.getByRole("switch", {name: "Use shared layout"});
	const apply = page.getByRole("button", {name: "Apply"});
	const save = async () => {
		await apply.click();
		await page.getByText("Confirm save").click();
		await expect(apply).toHaveCount(0);
	};
	await field.fill("[{instance_name}] {user} is here");
	await toggle.click();
	await save();
	await field.fill("");
	await expect(toggle).not.toBeChecked();
	await field.pressSequentially("Hi {user}");
	await expect(toggle).not.toBeChecked();
	await expect(page.locator(".cr-preview-card .cr-message")).toHaveText("Hi Ada");
	await page.getByRole("button", {name: "Restore default"}).click();
	await expect(toggle).toBeChecked();
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(toggle).not.toBeChecked();
	await field.fill("");
	await save();
	await expect(field).toHaveValue("**`{user}`** {action} · {online} online");
	await expect(toggle).toBeChecked();
	await field.fill("Hi {user}");
	await toggle.click();
	await field.fill("");
	await expect(toggle).toBeChecked();
});

test("a pending ping change does not keep the layout choice of a cleared chat message", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const field = await editEvent(page, "Player chat");
	const toggle = page.getByRole("switch", {name: "Use shared layout"});
	await page.getByLabel("Ping coordinates", {exact: true}).getByText("Off", {exact: true}).click();
	await expect(page.getByRole("button", {name: "Apply"})).toBeVisible();
	await field.fill("{user}: {content}");
	await toggle.click();
	await field.fill("");
	await expect(toggle).toBeChecked();
});

test("a template of a plugin that is gone can be removed on its own", async ({page}) => {
	await openDashboard(page, "provider-delayed-merge");
	await openTemplates(page);
	const field = await editEvent(page, "Surface export finished", "surface export");
	await field.fill("Ready!");
	await page.getByRole("button", {name: "Apply"}).click();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => typeof window.finishTemplateSave)).toBe("function");
	await page.evaluate(() => window.finishTemplateSave());
	await page.getByRole("button", {name: "another_plugin.ready"}).click();
	await expect(page.getByText("Another admin's wording")).toBeVisible();
	await page.getByRole("button", {name: "Remove saved template"}).click();
	await expect(page.getByText(/is removed when you apply/)).toBeVisible();
	await page.getByRole("button", {name: "Apply"}).click();
	const review = page.getByRole("dialog");
	await expect(review).toContainText("Another admin's wording");
	await expect(review).not.toContainText("Ready!");
	await page.getByText("Back to editing").click();
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(page.getByText("Another admin's wording")).toBeVisible();
	await editEvent(page, "Surface export finished", "surface export");
	await expect(field).toHaveValue("Ready!");
});

test("a plugin with no fields can use fixed text and a switch-only edit", async ({page}) => {
	await openDashboard(page, "provider");
	await pluginToggle(page, "surface export").click();
	await page.getByRole("button", {name: "Edit Surface export finished template"}).click();
	const field = page.getByLabel("Surface export finished template", {exact: true});
	await field.fill("   ");
	await expect(page.getByRole("button", {name: "Apply"})).toBeDisabled();
	await field.fill("Surface ready!");
	await expect(page.locator(".cr-preview-card")).toContainText("[Nauvis Hub] Surface ready!");
	await expect(page.getByRole("button", {name: /Send test/})).toHaveCount(0);
	const save = page.getByRole("button", {name: "Apply"});
	await save.click();
	await expect(page.getByRole("dialog")).toContainText("Shared layout");
	await page.getByText("Confirm save").click();
	await expect(save).toHaveCount(0);
	await page.getByRole("switch", {name: "Use shared layout"}).click();
	await expect(page.locator(".cr-preview-card")).not.toContainText("Nauvis Hub");
	await save.click();
	await expect(page.getByRole("dialog")).toContainText("Full message");
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => JSON.parse(window.controllerWrites["chat_relay.plugin_templates"])))
		.toEqual({"surface_export.export_finished": {schema: "", override: "Surface ready!"}});
	await expect(field).toHaveValue("Surface ready!");
	expect(await page.evaluate(() => window.testNotice)).toBeUndefined();
});

test("plugin drafts wait for the controller merge and retain concurrent edits on the next save", async ({page}) => {
	await openDashboard(page, "provider-delayed-merge");
	await openTemplates(page);
	const field = await editEvent(page, "Surface export finished", "surface export");
	await field.fill("Ready!");
	const apply = page.getByRole("button", {name: "Apply"});
	await apply.click();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => typeof window.finishTemplateSave)).toBe("function");
	await expect(field).toBeDisabled();
	await expect(page.getByLabel("Use shared layout", {exact: true})).toBeDisabled();
	await expect(page.getByLabel("Bold content", {exact: true})).toBeDisabled();
	await expect(page.getByText("Restore default", {exact: true})).toHaveCount(0);
	await page.evaluate(() => window.finishTemplateSave());
	await expect(apply).toHaveCount(0);
	await expect(field).toBeEnabled();
	await expect(page.getByRole("button", {name: "another_plugin.ready"})).toBeVisible();
	await field.fill("Ready again!");
	await apply.click();
	await expect(page.getByRole("dialog")).not.toContainText("another_plugin.ready");
	await page.getByText("Confirm save").click();
	await expect(apply).toHaveCount(0);
	expect(await page.evaluate(() => JSON.parse(window.controllerWrites["chat_relay.plugin_templates"]))).toEqual({
		"surface_export.export_finished": {schema: "", override: encodeOverride("Ready again!", true)},
		"another_plugin.ready": {schema: "", override: "Another admin's wording"},
	});
});

test("a failed plugin refresh explains the lock and retry or reconnect preserves the draft", async ({page}) => {
	await openDashboard(page, "platform-arrival");
	await pluginToggle(page, "surface export").click();
	await page.getByRole("button", {name: "Edit Platform Transfer Complete template"}).click();
	const field = page.getByLabel("Platform Transfer Complete template", {exact: true});
	const draft = "{ship_name} from {source_instance} arrived at {destination_instance}";
	await field.fill(draft);
	for (const recovery of ["retry", "resume", "connect"]) {
		await page.evaluate(() => {
			window.pluginEventsOffline = true;
			window.dispatchEvent(new Event("focus"));
		});
		await expect(field).toBeDisabled();
		await expect(field).toHaveValue(draft);
		await expect(page.getByText(/Plugin templates are read-only/)).toBeVisible();
		await page.evaluate(() => { window.pluginEventsOffline = false; });
		if (recovery === "retry") {
			await page.getByRole("button", {name: "Retry loading plugin events"}).click();
		} else {
			await page.evaluate(event => window.dispatchEvent(new Event(event)), recovery);
		}
		await expect(field).toBeEditable();
		await expect(field).toHaveValue(draft);
	}
	await field.press("Home");
	await field.pressSequentially("Ship ");
	await expect(field).toHaveValue(`Ship ${draft}`);
	await expect(page.locator(".cr-preview-card")).toContainText("Ship Odyssey from Nauvis arrived at Gleba");
	await page.getByRole("button", {name: "Revert", exact: true}).click();
	await expect(field).toHaveValue("`{ship_name}` arrived at {destination_instance}");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("a plugin event uses its own short variable names beside the base variables", async ({page}) => {
	for (const width of [1040, 390]) {
		await page.setViewportSize({width, height: 900});
		await openDashboard(page, "provider-variables");
		await pluginToggle(page, "statistics").click();
		await page.getByRole("button", {name: "Edit Session ended template"}).click();
		const field = page.getByLabel("Session ended template", {exact: true});
		const custom = page.getByRole("group", {name: "Custom variables", exact: true});
		const standard = page.getByRole("group", {name: "Variables", exact: true});
		await expect(custom.getByRole("button")).toHaveText(["{player}", "{built}", "{score}"]);
		await expect(standard.getByRole("button")).toHaveText(["{content}", "More variables…"]);
		const preview = page.locator(".cr-preview-card");
		await expect(preview).toContainText("[Nauvis Hub] Ada built 1,250 (score 1,200)");
		await page.getByRole("button", {name: "Insert {player} in session ended"}).click();
		await expect(field).toHaveValue("built {built} (score {score})");
		await field.fill("{player} scored {score} on {instance_version}, {plugin.built} built");
		await expect(preview).toContainText("[Nauvis Hub] Ada scored 1,200 on 2.0.77, 1,250 built");
		await expect(page.getByText(/Unknown placeholders/)).toHaveCount(0);
		await page.getByRole("button", {name: "Insert {score} in session ended"}).hover();
		await expect(preview.locator("mark")).toHaveText("1,200");
		await field.fill("{player} {plyer}");
		await expect(page.getByText("Unknown placeholders appear as typed: {plyer}")).toBeVisible();
	}
});

test("a variable that a plugin offers works in every template", async ({page}) => {
	for (const width of [1040, 390]) {
		await page.setViewportSize({width, height: 900});
		await openDashboard(page, "provider-defaults");
		await page.getByRole("button", {name: "Edit Player joins template"}).click();
		const field = page.getByLabel(/^Player joins? template$/i);
		await field.fill("{user} is on ");
		await page.getByRole("button", {name: "More variables…"}).click();
		await page.getByRole("dialog").getByRole("button", {name: /exp_server_list\.display_name/}).click();
		await expect(field).toHaveValue(/\{exp_server_list\.display_name\}/);
		await expect(page.locator(".cr-preview-card")).toContainText("is on display name");
		await expect(page.getByText(/No loaded plugin offers/)).toHaveCount(0);
		await field.fill("{user} {gone.name}");
		await expect(page.getByText("No loaded plugin offers {gone.name}. Discord shows a blank.")).toBeVisible();
	}
});
