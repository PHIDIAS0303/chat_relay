import {test, expect} from "@playwright/test";
import {editEvent, previewAll, openDashboard, openTemplates} from "./helpers.js";

test("short Chat Relay tabs fill the space under the Clusterio header", async ({page}) => {
	await page.setViewportSize({width: 1334, height: 1261});
	await openDashboard(page, "commands");
	const content = page.getByRole("main");
	// Model the flex column Clusterio gives PageLayout.
	await content.evaluate(node => {
		node.classList.add("site-layout-content");
		Object.assign(node.parentElement.style, {
			display: "flex", flexDirection: "column", minHeight: "1000px", marginTop: "118px",
		});
	});
	for (const name of ["Templates", "Commands", "Emojis", "Settings"]) {
		await page.getByRole("tab", {name, exact: true}).click();
		await expect(page.getByRole("tabpanel", {name, exact: true})).toBeVisible();
		expect((await content.boundingBox()).height).toBeGreaterThanOrEqual(1000);
	}
});

test("a template draft survives a trip to Emojis and back and stays in the review", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const template = page.getByLabel("Message template", {exact: true});
	await template.fill("{content} from {instance_name}");
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(page.locator(".change-review")).toHaveCount(0);
	await page.goBack();
	await expect(template).toBeVisible();
	await expect(template).toHaveValue("{content} from {instance_name}");
	await page.getByRole("button", {name: "Apply"}).click();
	const review = page.getByRole("dialog", {name: "Review 1 change"});
	await expect(review.getByRole("row", {name: /Message template/})).toContainText("{content} from {instance_name}");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("a direct link opens Templates and Back and Forward keep drafts from both tabs", async ({page}) => {
	await openDashboard(page);
	await page.goto("/?outage=&tab=templates");
	const templates = page.getByRole("tab", {name: "Templates"});
	const settings = page.getByRole("tab", {name: "Settings"});
	const nav = page.getByRole("navigation");
	await expect(templates).toHaveAttribute("aria-selected", "true");
	await expect(nav).toHaveText(/Chat Relay.*Templates$/);
	const template = page.getByLabel("Message template", {exact: true});
	await template.fill("{content}!");
	await nav.getByRole("link", {name: "Chat Relay"}).click();
	await expect(settings).toHaveAttribute("aria-selected", "true");
	await expect(page).not.toHaveURL(/tab=/);
	const prefix = page.getByRole("textbox", {name: "In-game prefix"});
	await prefix.fill("[Team]");
	await page.goBack();
	await expect(templates).toHaveAttribute("aria-selected", "true");
	await expect(template).toHaveValue("{content}!");
	await page.goForward();
	await expect(settings).toHaveAttribute("aria-selected", "true");
	await expect(prefix).toHaveValue("[Team]");
	await page.getByRole("button", {name: "Apply"}).click();
	const review = page.getByRole("dialog", {name: "Review 2 changes"});
	await expect(review.getByRole("row", {name: /Message template/})).toContainText("{content}!");
	await expect(review.getByRole("row", {name: /In-game prefix/})).toContainText("[Team]");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await review.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.message_template": "{content}!", "chat_relay.in_game_prefix": "[Team]",
	});
	await expect(page.locator(".change-review")).toHaveCount(0);
	await templates.click();
	await expect(template).toHaveValue("{content}!");
});

for (const width of [1040, 390]) {
	test(`a problem on the other tab blocks Apply and can be found at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 844});
		await openDashboard(page);
		await openTemplates(page);
		const chat = await editEvent(page, "Player chat");
		await chat.fill("{user}");
		const bar = page.getByRole("region", {name: "Unsaved changes"});
		await expect(bar).toContainText("Invalid player chat template");
		await expect(bar.getByRole("button")).toHaveText(["Revert", "Apply"]);
		const settings = page.getByRole("tab", {name: "Settings"});
		await settings.click();
		await expect(bar).toContainText("Invalid player chat template");
		await expect(bar.getByRole("button", {name: "Apply"})).toBeDisabled();
		// The link must reach the start of the tab from anywhere in a long page.
		await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
		await bar.getByRole("button", {name: "Open Templates"}).click();
		const templates = page.getByRole("tab", {name: "Templates"});
		await expect(templates).toBeFocused();
		await expect(templates).toBeInViewport({ratio: 1});
		await expect(page.getByRole("alert")).toContainText("Player chat template is invalid. Include {content}");
		await chat.fill("{user}: {content}");
		await expect(bar.getByRole("button", {name: "Apply"})).toBeEnabled();

		await settings.click();
		await page.getByLabel("Player invite").fill("expired");
		await page.getByLabel("Player invite").blur();
		await expect(bar).toContainText("Invalid settings (1)");
		await expect(bar.getByRole("button")).toHaveText(["Revert", "Apply"]);
		await openTemplates(page);
		await bar.getByRole("button", {name: "Open Settings"}).click();
		await expect(settings).toBeFocused();
		await expect(page.getByLabel("Player invite")).toHaveValue("expired");
		await page.getByRole("button", {name: "Revert"}).click();
		await expect(bar).toHaveCount(0);
		await openTemplates(page);
		await expect(chat).toHaveValue("**`{user}`**: {content}");
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	});
}

test("Settings warns about a saved template that Discord cannot use", async ({page}) => {
	await openDashboard(page, "invalid-template");
	const warning = page.getByRole("alert");
	await expect(warning).toContainText("The saved player chat template is invalid. Messages use the shared template.");
	await expect(page.getByRole("region", {name: "Unsaved changes"})).toHaveCount(0);
	await warning.getByRole("button", {name: "Open Templates"}).click();
	await expect(page.getByRole("tab", {name: "Templates"})).toBeFocused();
	await expect(page).toHaveURL(/event=CHAT/);
	await page.getByLabel("Player chat template", {exact: true}).fill("{user}: {content}");
	await page.getByRole("tab", {name: "Settings"}).click();
	await expect(page.getByRole("alert")).toHaveCount(0);
});

test("the bar names a problem on the open tab first", async ({page}) => {
	await openDashboard(page);
	const bar = page.getByRole("region", {name: "Unsaved changes"});
	await page.getByRole("textbox", {name: "In-game prefix"}).fill("[gps=1,2]");
	await openTemplates(page);
	const template = page.getByLabel("Message template", {exact: true});
	await template.fill("no content");
	await expect(bar).toContainText("Invalid message template");
	await expect(bar.getByRole("button")).toHaveText(["Revert", "Apply"]);
	await page.getByRole("tab", {name: "Settings"}).click();
	await expect(bar).toContainText("Invalid in-game prefix");
	await expect(bar.getByRole("button")).toHaveText(["Revert", "Apply"]);
	await openTemplates(page);
	await template.fill("{content}");
	await expect(bar).toContainText("Invalid in-game prefix");
	await expect(bar.getByRole("button", {name: "Open Settings"})).toBeVisible();
	await expect(bar.getByRole("button", {name: "Apply"})).toBeDisabled();
});

test("the bar says when Revert would drop edits on the other tab", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	await openDashboard(page);
	const bar = page.getByRole("region", {name: "Unsaved changes"}).getByRole("status");
	await page.getByRole("textbox", {name: "In-game prefix"}).fill("[Team]");
	await expect(bar).toHaveText("You have unsaved changes");
	await openTemplates(page);
	await expect(bar).toHaveText("Unsaved changes in Settings");
	await page.getByLabel("Message template", {exact: true}).fill("> {content}");
	await expect(bar).toHaveText("Unsaved changes in Settings and Templates");
	await page.getByRole("tab", {name: "Settings"}).click();
	await expect(bar).toHaveText("Unsaved changes in Settings and Templates");
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("an invalid prefix names its tab from Templates", async ({page}) => {
	await openDashboard(page);
	await page.getByRole("textbox", {name: "In-game prefix"}).fill("[gps=1,2]");
	const bar = page.getByRole("region", {name: "Unsaved changes"});
	await expect(bar).toContainText("Invalid in-game prefix");
	await expect(bar.getByRole("button")).toHaveText(["Revert", "Apply"]);
	await openTemplates(page);
	await expect(bar).toContainText("Invalid in-game prefix");
	await expect(bar.getByRole("button", {name: "Open Settings"})).toBeVisible();
});

for (const state of ["missing", "disabled"]) {
	test(`Emojis stays hidden with Asset Library ${state}, including bookmarked servers`, async ({page}) => {
		await page.addInitScript(value => {
			window.pluginInfos = value === "missing" ? [] : [["asset_library", {enabled: false}]];
		}, state);
		await openDashboard(page, "commands");
		await expect(page.getByRole("tab", {name: "Emojis"})).toHaveCount(0);
		await expect(page.getByRole("tab", {name: "Commands"})).toBeVisible();

		await page.goto("/?outage=commands&tab=emojis&server=200000000000000001");
		await expect(page.getByRole("tabpanel", {name: "Settings"})).toBeVisible();
		await expect(page.getByRole("tab", {name: "Emojis"})).toHaveCount(0);
		await openTemplates(page);
		await expect(page).not.toHaveURL(/server=/);
		await page.goBack();
		await expect(page.getByRole("tabpanel", {name: "Settings"})).toBeVisible();
		expect(await page.evaluate(() => [window.packReads, window.externalReads])).toEqual([undefined, undefined]);
	});
}

test("Emojis remains available when the enabled library cannot supply previews", async ({page}) => {
	await openDashboard(page, "artwork");
	await expect(page.getByText("Images unknown")).toBeVisible();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(page.getByRole("tabpanel", {name: "Emojis"})).toContainText("Pack 7");
});

test("the legacy Graphics plugin still enables Emojis", async ({page}) => {
	await page.addInitScript(() => { window.pluginInfos = [["graphics", {enabled: true}]]; });
	await openDashboard(page);
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(page.getByRole("tabpanel", {name: "Emojis"})).toContainText("Pack 7");
});

test("Notifications leads to the editor and Back returns", async ({page}) => {
	await openDashboard(page);
	await page.getByRole("button", {name: "Templates", exact: true}).press("Enter");
	await expect(page.getByRole("tab", {name: "Templates"})).toBeFocused();
	await expect(page.getByLabel("Message template", {exact: true})).toBeVisible();
	await page.goBack();
	await expect(page.getByRole("tab", {name: "Settings"})).toHaveAttribute("aria-selected", "true");
	await expect(page.getByRole("button", {name: "Templates", exact: true})).toBeVisible();
});

test("Templates is read only without controller write access and absent without read access", async ({page}) => {
	await openDashboard(page, "controller-reader");
	await openTemplates(page);
	await expect(page.locator("header")).toContainText("Read only");
	const panel = page.getByRole("tabpanel", {name: "Templates"});
	await expect(panel.getByLabel("Message template", {exact: true})).toBeDisabled();
	await previewAll(page);
	await expect(panel.getByRole("button", {name: "{content}", exact: true})).toBeDisabled();
	await editEvent(page, "Player chat");
	await expect(panel.getByLabel("Player chat template", {exact: true})).toBeDisabled();
	await expect(panel.getByRole("radio", {name: "Coordinates"})).toBeDisabled();
	await expect(panel.getByRole("button", {name: /Send test|Reset layout|Restore default/})).toHaveCount(0);
	await expect(panel.getByRole("table", {name: "Discord preview"})).toContainText("Copper is running low");

	await page.goto("/?outage=no-controller&tab=templates");
	await expect(page.getByRole("table", {name: "Channel routing"})).toBeVisible();
	await expect(page.getByRole("tab")).toHaveCount(0);
	await expect(page.getByLabel("Message template", {exact: true})).toHaveCount(0);
});

test("Send test says why it is unavailable while the bot token is edited in Settings", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const send = page.getByRole("button", {name: /Send test/});
	await expect(send).toBeEnabled();
	await expect(send).not.toHaveAttribute("title");
	await page.getByRole("tab", {name: "Settings"}).click();
	await page.getByRole("button", {name: "Manage bot"}).click();
	await page.getByText("Rotate token").click();
	await page.getByLabel(/token/i).last().fill("draft-token");
	await openTemplates(page);
	await expect(send).toBeDisabled();
	await expect(send).toHaveAttribute("title", /Check the bot in Settings/);
});
