import {test, expect} from "@playwright/test";
import {previewAll, previewCount, openDashboard, openTemplates, routeCheckbox, pluginToggle} from "./helpers.js";

for (const width of [1040, 390]) {
	test(`plugin notices preview and save only on confirmation at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 960});
		await openDashboard(page, "provider");
		await pluginToggle(page, "surface export").click();
		const label = "Surface export finished";
		const toggle = routeCheckbox(page, label, "Maintenance");
		await expect(toggle).not.toBeChecked();
		await openTemplates(page);
		await previewAll(page);
		const preview = page.getByRole("table", {name: "Discord preview"});
		await expect(preview.getByRole("row", {name: /Surface export finished/}))
			.toContainText("[Nauvis Hub] Surface export finished for Nauvis_7 *ok*");
		await page.getByRole("tab", {name: "Settings"}).click();
		await toggle.click();
		await page.getByRole("button", {name: "Revert"}).click();
		await expect(toggle).not.toBeChecked();
		await toggle.click();
		await page.getByRole("button", {name: "Apply"}).click();
		await expect(page.getByRole("dialog")).toContainText("surface_export.export_finished");
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
		await page.getByText("Confirm save").click();
		await expect.poll(() => page.evaluate(() => (
			window.controllerWrites?.["chat_relay.plugin_notifications"]
		))).toEqual({"surface_export.export_finished": {enabled: true, maintenance: true}});
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
	});

	test(`settings actions stay below the Clusterio bar while scrolling at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 720});
		await openDashboard(page);
		// The standalone fixture normally omits Clusterio's sticky navigation bar.
		await page.getByRole("main").evaluate(main => {
			main.classList.add("site-layout-content");
			const bar = document.createElement("div");
			bar.style.cssText = "position:sticky;top:0;height:64px;z-index:100;background:#001529";
			main.before(bar);
		});
		const prefix = page.getByLabel("In-game prefix", {exact: true});
		await prefix.fill("[test]");
		const bar = page.getByRole("region", {name: "Unsaved changes"});
		const clearsBar = async field => {
			const rect = await field.boundingBox();
			return rect.y + rect.height <= (await bar.boundingBox()).y;
		};
		await expect.poll(() => clearsBar(prefix)).toBe(true);
		await page.keyboard.press("Tab"); // Reset
		await page.keyboard.press("Tab");
		const link = page.getByRole("button", {name: "Templates", exact: true});
		await expect(link).toBeFocused();
		await expect.poll(() => clearsBar(link)).toBe(true);
		await prefix.focus();
		if (width === 390) { await page.setViewportSize({width, height: 320}); }
		// Put the previous control under the pinned actions, then tab back to it.
		const help = page.getByRole("button", {name: "About the in-game prefix"});
		await help.evaluate(el => window.scrollBy(0, el.getBoundingClientRect().top - 80));
		await page.keyboard.press("Shift+Tab");
		await expect(help).toBeFocused();
		const header = page.locator("header");
		const box = await header.boundingBox();
		expect((await help.boundingBox()).y).toBeGreaterThanOrEqual(box.y + box.height);
		await page.setViewportSize({width, height: 720});
		await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
		await expect(header).toBeInViewport({ratio: 1});
		expect((await header.boundingBox()).y).toBeGreaterThanOrEqual(64);
		await header.getByText("Manage bot").click();
		await expect(page.getByRole("menuitem", {name: "Refresh"})).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(bar).toContainText("You have unsaved changes");
		await expect(bar).toBeInViewport({ratio: 1});
		const bounds = await bar.boundingBox();
		expect(bounds.y + bounds.height).toBe(720 - 24);
		const last = routeCheckbox(page, "Research Complete", "Maintenance");
		await last.focus();
		const end = await page.locator("label", {has: last}).boundingBox();
		expect(end.y + end.height).toBeLessThanOrEqual(bounds.y);
		await bar.getByText("Apply").click();
		await page.getByRole("button", {name: "Back to editing"}).click();
		await expect(prefix).toHaveValue("[test]");
		await bar.getByText("Revert").click();
		await expect(bar).toHaveCount(0);
		await openTemplates(page);
		await expect(header.getByRole("button")).toHaveText(["Manage bot"]);
		const template = page.getByLabel("Message template", {exact: true});
		await template.fill("{content}!");
		await expect.poll(() => clearsBar(template)).toBe(true);
		const insert = page.getByRole("button", {name: "{content}", exact: true});
		await insert.evaluate(el => window.scrollBy(0, el.getBoundingClientRect().top - (innerHeight - 50)));
		await page.keyboard.press("Tab");
		await expect(insert).toBeFocused();
		await expect.poll(() => clearsBar(insert)).toBe(true);
		await expect(header).toBeInViewport({ratio: 1});
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
		await page.getByRole("tab", {name: "Emojis"}).click();
		await expect(header.getByRole("button")).toHaveText(["Manage bot"]);
	});

	test(`dashboard at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 960});
		await openDashboard(page);
		await expect(page.locator("header").getByRole("button")).toHaveText(["Manage bot"]);
		await expect(page.getByRole("main")).toHaveScreenshot(`dashboard-${width}.png`);
		await openTemplates(page);
		await expect(page.locator(".cr-extended").getByText("Both", {exact: true})).toHaveCount(0);
		await page.getByLabel("Timestamp format", {exact: true}).getByText("Discord", {exact: true}).click();
		await previewAll(page);
		const preview = page.getByRole("table", {name: "Discord preview"});
		await expect(preview.getByRole("row")).toHaveCount(previewCount + 1);
		await expect(preview.getByRole("row", {name: /Rocket launched/})).toContainText("100 rockets launched");
		await expect(preview.getByRole("row", {name: /Research Complete/}))
			.toContainText("Mining productivity at level 6");
		await expect(preview.locator(".cr-research img")).toHaveCount(0);
		await expect(preview.getByRole("row", {name: /Player deaths/})).toContainText("was killed by a big biter");
		await expect(preview.locator(".cr-achievement")).toContainText("Getting on track");
		await expect(preview.locator(".cr-achievement")).toContainText("Build a locomotive.");
		await expect(preview).toContainText("3:05 AM - ");
		await expect(preview.locator(".cr-achievement img")).toHaveCount(0);
		await expect(preview).not.toContainText("-test");
		await page.mouse.move(0, 0);
		// Capture the full page from the top, regardless of which preview control scrolled into view.
		await preview.getByRole("img", {name: /Sample Atlas/}).evaluate(img => img.decode());
		await page.evaluate(() => {
			document.activeElement?.blur();
			window.scrollTo(0, 0);
		});
		await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
		await expect(page.getByRole("main")).toHaveScreenshot(`templates-${width}.png`);
	});
}

test("an empty server list explains how to invite the bot until Refresh finds a server", async ({page}) => {
	await openDashboard(page, "new-bot");
	const hint = page.getByRole("status").filter({hasText: "Invite bot"});
	const server = page.getByRole("combobox", {name: "Discord server for Default"});
	await expect(server).toBeDisabled();
	await expect(hint).toHaveCount(0);
	await page.evaluate(() => window.replyServers({listed: true, servers: []}));
	await expect(server).toBeEnabled();
	await expect(hint).toContainText("Manage bot → Invite bot");
	await expect(hint).toContainText("Refresh");

	const manage = page.getByRole("button", {name: "Manage bot"});
	await manage.click();
	await expect(page.getByRole("link", {name: "Invite bot"})).toHaveAttribute("href", /client_id=100000000000000001/);
	await page.getByRole("menuitem", {name: "Rotate token"}).click();
	await expect(hint).toHaveCount(0);
	await page.getByRole("button", {name: "Cancel", exact: true}).click();
	await expect(hint).toBeVisible();

	const prefix = page.getByRole("textbox", {name: "In-game prefix"});
	await prefix.fill("[test]");
	await page.evaluate(() => { window.joinedServer = true; });
	await manage.click();
	await page.getByRole("menuitem", {name: "Refresh"}).click();
	await server.press("ArrowDown");
	await expect(page.locator(".ant-select-dropdown:visible").getByText("Solar")).toBeVisible();
	await server.fill("unmatched");
	await expect(page.getByText("No matching name or accessible ID")).toBeVisible();
	await expect(hint).toHaveCount(0);
	await expect(prefix).toHaveValue("[test]");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("a replacement bot never inherits the empty list from a status outage", async ({page}) => {
	await openDashboard(page, "new-bot");
	const hint = page.getByRole("status").filter({hasText: "Invite bot"});
	const server = page.getByRole("combobox", {name: "Discord server for Default"});
	await page.evaluate(() => window.replyServers({listed: true, servers: []}));
	await expect(hint).toBeVisible();
	await page.evaluate(() => { window.statusUnavailable = true; });
	await page.clock.fastForward(61_000);
	await expect(page.getByText("Couldn’t check bot status.")).toBeVisible();
	await expect(server).toBeDisabled();
	await page.evaluate(() => window.replyServers({listed: true, servers: []}));
	await expect(server).toBeEnabled();
	await expect(hint).toHaveCount(0);

	await page.evaluate(() => {
		window.statusUnavailable = false;
		window.replacedBot = true;
	});
	await page.clock.fastForward(61_000);
	await expect(page.getByText("ReplacementBot", {exact: true})).toBeVisible();
	await expect(hint).toHaveCount(0);
	await expect(server).toBeDisabled();
	await page.evaluate(() => window.replyServers({listed: true, servers: [
		{id: "400000000000000001", name: "Factory", icon: null},
	]}));
	await expect(server).toBeEnabled();
	await server.press("ArrowDown");
	await expect(page.locator(".ant-select-dropdown:visible").getByText("Factory")).toBeVisible();
	await expect(hint).toHaveCount(0);
});

test("an unavailable server list does not suggest inviting the bot", async ({page}) => {
	await openDashboard(page, "new-bot");
	const loading = page.locator(".cr-routing .ant-select-loading");
	await expect(loading.first()).toBeVisible();
	await page.evaluate(() => window.replyServers({listed: false, servers: []}));
	await expect(loading).toHaveCount(0);
	await expect(page.getByRole("combobox", {name: "Discord server for Default"})).toBeDisabled();
	await expect(page.getByRole("status").filter({hasText: "Invite bot"})).toHaveCount(0);
});

test("bot actions and notification guidance are available on demand", async ({page}) => {
	await openDashboard(page);
	await page.locator("header").getByText("Manage bot").click();
	await expect(page.getByRole("menuitem")).toHaveCount(4);
	await expect(page.getByRole("menuitem", {name: "Item icons"})).toHaveCount(0);
	await page.getByText("Remove token").click();
	await page.getByText("Undo removal").click();
	await expect(page.locator(".change-review")).toHaveCount(0);
	await page.getByRole("button", {name: "Edit Autosaves template"}).press("Enter");
	await expect(page.getByRole("textbox", {name: "Autosaves template", exact: true})).toBeVisible();
});

test("a first edit near the bottom stays visible above the pending changes bar", async ({page}) => {
	await page.setViewportSize({width: 320, height: 568});
	await openDashboard(page);
	const last = routeCheckbox(page, "Research Complete", "Maintenance");
	await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
	await last.focus();
	await last.press("Space");
	const bar = page.getByRole("region", {name: "Unsaved changes"});
	await expect(bar).toBeInViewport({ratio: 1});
	await expect.poll(async () => {
		const focused = await page.locator("label", {has: last}).boundingBox();
		return focused.y + focused.height <= (await bar.boundingBox()).y;
	}).toBe(true);
	await page.keyboard.press("Tab");
	await expect(bar.getByRole("button", {name: "Revert"})).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(bar).toHaveCount(0);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("the Emojis header leaves settings actions and drafts on Settings", async ({page}) => {
	await openDashboard(page);
	const prefix = page.getByRole("textbox", {name: "In-game prefix"});
	await prefix.fill("[Team]");
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(page.locator("header")).not.toContainText(/Apply|Revert|unsaved/i);
	await expect(page.locator(".change-review")).toHaveCount(0);
	await page.getByRole("tab", {name: "Settings"}).click();
	await expect(prefix).toHaveValue("[Team]");
	await expect(page.getByRole("button", {name: "Revert"})).toBeEnabled();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("review blocks refused invites and shows channel names without exposing codes", async ({page}) => {
	await openDashboard(page);
	const invite = page.getByLabel("Player invite");
	const save = page.getByRole("button", {name: "Apply"});
	await invite.fill("expired");
	await invite.blur();
	await expect(page.getByText("Invalid settings (1)")).toBeVisible();
	await expect(save).toBeDisabled();
	await invite.fill("mockInvite");
	await page.getByRole("button", {name: "Reset Dev Two to default"}).click();
	await save.click();
	const review = page.getByRole("dialog", {name: "Review 2 changes"});
	await expect(review.getByRole("row", {name: "Controller Player invite Empty Configured"})).toBeVisible();
	await expect(review.getByRole("row", {name: "Dev Two Chat channel Solar / #outpost Inherit"})).toBeVisible();
	await expect(review).not.toContainText("mockInvite");
});

test("rotation redacts the token and ignores a late health check from the old bot", async ({page}) => {
	await openDashboard(page, "rotation");
	await page.getByText("Manage bot").click();
	await page.getByText("Rotate token").click();
	await page.getByLabel("Bot token", {exact: true}).fill("mock.private.token");
	await page.getByRole("button", {name: "Apply"}).click();
	const review = page.getByRole("dialog", {name: "Review 1 change"});
	await expect(review.getByRole("row", {name: "Controller Bot token Hidden Set new token"})).toBeVisible();
	await expect(review).not.toContainText("mock.private.token");
	await page.clock.fastForward(61_000);
	await review.getByText("Confirm save").click();
	await expect(page.locator(".change-review")).toHaveCount(0);
	await page.clock.runFor(1500);
	await expect(page.getByText("ReplacementBot", {exact: true})).toBeVisible();
});
