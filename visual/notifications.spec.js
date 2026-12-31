import {test, expect} from "@playwright/test";
import {labels, routingTable, openDashboard, clearPicker, routeCheckbox, bothButton, pluginToggle} from "./helpers.js";

const blue = "rgb(71, 157, 255)";
const yellow = "rgb(255, 196, 91)";

test("checking both routes keeps separate colors and clearing one leaves the other checked", async ({page}) => {
	await openDashboard(page, "provider");
	await pluginToggle(page, "surface export").click();
	for (const name of ["Research Complete", "Surface export finished"]) {
		const group = page.getByRole("group", {name, exact: true});
		await expect(group.getByRole("checkbox")).toHaveCount(2);
		await expect(group.getByRole("button")).toHaveCount(0);
		const regular = routeCheckbox(page, name, "Regular");
		const maintenance = routeCheckbox(page, name, "Maintenance");
		await expect(regular).toHaveAccessibleDescription("Multiple channels");
		await expect(maintenance).toHaveAccessibleDescription("#operations");
		await regular.check();
		await regular.focus();
		await regular.hover();
		await page.clock.runFor(500);
		await expect(page.getByRole("tooltip")).toHaveCount(0);
		await page.keyboard.press("Tab");
		await expect(maintenance).toBeFocused();
		await page.keyboard.press("Space");
		await expect(maintenance).toBeChecked();
		await expect(regular).toBeChecked();
		const card = control => group.locator("label", {has: control});
		await expect(card(regular)).toHaveCSS("border-top-color", blue);
		await expect(card(maintenance)).toHaveCSS("border-top-color", yellow);
		await card(regular).getByText("Multiple channels").click();
		await expect(regular).not.toBeChecked();
		await expect(maintenance).toBeChecked();
		await maintenance.uncheck();
		await expect(regular).not.toBeChecked();
		await expect(maintenance).not.toBeChecked();
		await expect(card(maintenance)).toHaveCSS("border-top-color", await card(regular).evaluate(
			el => getComputedStyle(el).borderTopColor));
	}
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("maintenance pickers share the yellow outline on default and inherited routes", async ({page}) => {
	await openDashboard(page);
	const picker = name => routingTable(page).locator(".ant-select", {
		has: page.getByRole("combobox", {name, exact: true}),
	}).locator(".ant-select-selector");
	for (const name of ["Default", "Dev One", "Dev Two"]) {
		await expect(picker(`Maintenance channel for ${name}`)).toHaveCSS("border-top-color", yellow);
		await expect(picker(`Discord channel for ${name}`)).not.toHaveCSS("border-top-color", yellow);
	}
	await clearPicker(page, "Maintenance channel for Default");
	await expect(picker("Maintenance channel for Default")).toHaveCSS("border-top-color", yellow);
});

const deliverySummary = dialog => dialog.getByRole("group", {name: "Notification delivery"});

for (const width of [1334, 390, 320]) {
	test(`six changes stay in six rows with one short channel summary at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: width === 1334 ? 900 : 600});
		await openDashboard(page);
		for (const label of ["Player kicks", "Player joins and leaves", "Instance status", "Rocket launched"]) {
			await page.getByLabel(`${label} · Maintenance`, {exact: true}).click();
		}
		await page.getByRole("combobox", {name: "Maintenance channel for Default"}).press("ArrowDown");
		await page.locator(".ant-select-item-option").filter({hasText: "news"}).click();
		await page.getByRole("button", {name: "Apply"}).click();
		const dialog = page.getByRole("dialog", {name: "Review 6 changes"});
		await expect(dialog.locator("tbody tr")).toHaveCount(6);
		await expect(dialog.getByRole("row", {name: /Regular Both/})).toHaveCount(4);
		await expect(dialog.getByRole("row", {name: /Instance status On Off/})).toHaveCount(1);
		await expect(dialog.getByRole("row", {name: /Maintenance channel.*operations.*news/})).toHaveCount(1);
		await expect(dialog).not.toContainText(/After saving|Dev One|Dev Two/);
		await expect(deliverySummary(dialog)).toHaveText("Multiple channels");
		const list = dialog.getByRole("region", {name: "Changes to review"});
		expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
		if (width === 1334) {
			expect(await list.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
		}
		await expect(dialog.getByRole("button", {name: "Confirm save"})).toBeInViewport({ratio: 1});
		await dialog.getByRole("button", {name: "Back to editing"}).click();
		await expect(dialog).toBeHidden();
		await page.getByRole("button", {name: "Apply"}).press("Enter");
		await expect(dialog.locator("tbody tr")).toHaveCount(6);
		await expect(dialog.locator(":focus")).toHaveCount(1);
		await page.keyboard.press("Escape");
		await expect(dialog).toBeHidden();
		const writes = await page.evaluate(() => [window.controllerWrites, window.instanceWrites]);
		expect(writes).toEqual([undefined, undefined]);
	});
}

for (const label of ["Research Complete", "Surface export finished"]) {
	test(`concurrent switch to single channel prevents a stale ${label} save`, async ({page}) => {
		await openDashboard(page, "provider-mode-conflict");
		if (label === "Surface export finished") { await pluginToggle(page, "surface export").click(); }
		await routeCheckbox(page, label, "Maintenance").click();
		await page.getByRole("button", {name: "Apply"}).click();
		await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
		await page.getByText("Confirm save").click();
		await expect(page.getByRole("alert")).toContainText("Changed since your review");
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	});
}

for (const [outage, label, side] of [
	["chat-conflict", "Player chat direction", "Factorio"],
	["autosave-conflict", "Autosaves", "Maintenance"],
	["join-conflict", "Player joins and leaves", "Regular"],
]) {
	test(`a concurrent edit to the selected ${label} blocks the entire save`, async ({page}) => {
		await openDashboard(page, outage);
		const button = side === "Factorio"
			? page.getByRole("button", {name: side, exact: true}) : routeCheckbox(page, label, side);
		await button.click();
		await page.getByRole("button", {name: "Apply"}).click();
		await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
		await page.getByText("Confirm save").click();
		await expect(page.getByRole("alert")).toContainText("Changed since your review");
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	});
}

for (const [route, label, side, changed] of [
	["default", "Autosaves", "Maintenance", "Default · Maintenance channel"],
	["spaces-default", "Autosaves", "Maintenance", "Default · Maintenance channel"],
	["instance", "Autosaves", "Regular", "Dev One · Chat channel"],
	["aux", "Surface export finished", "Maintenance", "Dev One · Maintenance channel"],
	["default", "Host connections", "Regular", "Default · Maintenance channel"], // Adds Regular to Maintenance.
	["aux", "Autosaves", "Regular"],
	["instance", "Host connections", "Regular"],
]) {
	test(`confirm ${label} ${side} after ${route} route changes`, async ({page}) => {
		await openDashboard(page, `provider-route-${route}`);
		if (label === "Surface export finished") { await pluginToggle(page, "surface export").click(); }
		await routeCheckbox(page, label, side).click();
		await page.getByRole("button", {name: "Apply"}).click();
		await expect(deliverySummary(page.getByRole("dialog"))).toBeVisible();
		await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
		await page.getByText("Confirm save").click();
		if (changed) {
			await expect(page.getByRole("alert")).toContainText(`Changed since your review: ${changed}.`);
			expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
			await expect(page.getByRole("button", {name: "Revert"})).toBeEnabled();
			await expect(routeCheckbox(page, label, side)).toBeChecked();
		} else {
			await expect.poll(() => page.evaluate(() => window.controllerWrites)).toBeDefined();
			await expect(page.locator(".change-review")).toHaveCount(0);
		}
	});
}

test("rocket info explains the per-force launch milestones and save requirement", async ({page}) => {
	await openDashboard(page);
	await expect(page.locator(".cr-notice .cr-info")).toHaveCount(0);
	await page.getByRole("button", {name: "Edit Rocket launched template"}).click();
	const tip = page.locator(".cr-template");
	await expect(tip).toContainText("1, 2, 5, 10, 20, 50, 100, 200, 500, 1,000, 2,000, 5,000");
	await expect(tip).toContainText("per force");
	await expect(tip).toContainText("Requires save patching.");
});

test("turning originally disabled alerts on and off clears any transient destination", async ({page}) => {
	await openDashboard(page, "provider");
	await pluginToggle(page, "surface export").click();
	for (const label of ["Autosaves", "Surface export finished"]) {
		const regular = routeCheckbox(page, label, "Regular");
		const maintenance = routeCheckbox(page, label, "Maintenance");
		await regular.check();
		await maintenance.check();
		await regular.uncheck();
		await maintenance.uncheck();
		await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
		await regular.click();
		await regular.click();
		await expect(page.locator(".change-review")).toHaveCount(0);
	}
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("review and save one chat direction and two maintenance-only events", async ({page}) => {
	await openDashboard(page, "provider");
	await pluginToggle(page, "surface export").click();
	await page.getByRole("button", {name: "Discord", exact: true}).click();
	for (const name of ["Research Complete", "Surface export finished"]) {
		const regular = routeCheckbox(page, name, "Regular");
		const maintenance = routeCheckbox(page, name, "Maintenance");
		await regular.check();
		await maintenance.check();
		await maintenance.uncheck();
		await expect(regular).toBeChecked();
		await maintenance.check();
		await regular.uncheck();
		await expect(maintenance).toBeChecked();
	}
	await page.getByRole("button", {name: "Apply"}).click();
	const review = page.getByRole("dialog");
	await expect(review).toContainText("Factorio to Discord");
	await expect(review.getByRole("row", {name: /^Controller Research Complete/})).toContainText("Maintenance");
	await expect(review.getByRole("row", {name: /^Plugin notifications surface_export/})).toContainText("Maintenance");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.factorio_to_discord": "false",
		"chat_relay.maintenance_research_finished": "true", "chat_relay.both_research_finished": "false",
		"chat_relay.plugin_notifications": {"surface_export.export_finished": {enabled: true, maintenance: true}},
	});
});

test("chat keeps its direction controls with a blue arrow out and a yellow arrow back", async ({page}) => {
	await openDashboard(page);
	const group = page.getByRole("group", {name: "Player chat direction"});
	const center = bothButton(page, "Player chat direction");
	const game = group.getByRole("button", {name: "Factorio", exact: true});
	const discord = group.getByRole("button", {name: "Discord", exact: true});
	const out = center.locator(".cr-right");
	const back = center.locator(".cr-left");
	const check = async flow => {
		await expect(group).toHaveAttribute("data-flow", flow);
		const right = flow === "both" || flow === "right";
		const left = flow === "both" || flow === "left";
		await expect(game).toHaveAttribute("aria-pressed", String(right));
		await expect(discord).toHaveAttribute("aria-pressed", String(left));
		await expect(center).toHaveAttribute("aria-pressed", right === left ? String(right) : "mixed");
		await expect(out).toHaveCSS("opacity", right ? "1" : "0");
		await expect(back).toHaveCSS("opacity", left ? "1" : "0");
	};
	await check("both");
	await expect(out).toHaveCSS("stroke", "rgb(121, 183, 255)");
	await expect(back).toHaveCSS("stroke", yellow);
	expect((await out.boundingBox()).y).toBeLessThan((await back.boundingBox()).y);
	await expect(center).toHaveCSS("border-left-color", blue);
	await expect(center).toHaveCSS("border-right-color", yellow);
	await game.click();
	await check("right");
	await discord.click();
	await check("both");
	await discord.click();
	await check("left");
	await game.click();
	await check("both");
	await center.press("Space");
	await check("off");
	await game.click();
	await check("right");
	await game.click();
	await check("off");
	await discord.click();
	await check("left");
	await center.press("Enter");
	await check("both");
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("notification headings explain Discord access without changing routes", async ({page}) => {
	await openDashboard(page);
	const heading = page.locator(".cr-notice-heading");
	await expect(heading.getByText("Discord text channels", {exact: true})).toBeVisible();
	const help = heading.getByRole("button", {name: "About Discord channel access"});
	const hint = page.getByRole("tooltip");
	const prefix = page.getByLabel("In-game prefix", {exact: true});
	await prefix.focus();
	await help.hover();
	await expect(hint).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(hint).toBeHidden();
	await expect(prefix).toBeFocused();
	await help.focus();
	await expect(hint).toContainText("public chat");
	await expect(hint).toContainText("staff alerts");
	await expect(hint).toContainText("in Discord");
	await expect(help).toHaveAccessibleDescription(/staff alerts/);
	await help.press("Escape");
	await expect(hint).toBeHidden();
	await expect(help).toBeFocused();
	await help.press("Enter");
	await expect(hint).toBeVisible();
	await page.keyboard.press("Tab");
	await expect(hint).toBeHidden();
	await page.getByText("Single channel", {exact: true}).click();
	await expect(heading.getByText("Discord text channel", {exact: true})).toBeVisible();
	await expect(heading.getByText("Maintenance", {exact: true})).toHaveCount(0);
	await help.focus();
	await expect(page.getByRole("tooltip")).toContainText("regular channel");
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(routeCheckbox(page, "Instance status", "Maintenance")).toBeChecked();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test.describe("notification channel help on touch screens", () => {
	test.use({hasTouch: true, viewport: {width: 390, height: 844}});

	test("one tap opens the access hint and tapping outside dismisses it", async ({page}) => {
		await openDashboard(page);
		await page.getByRole("button", {name: "About Discord channel access"}).tap();
		const hint = page.getByRole("tooltip");
		await expect(hint).toBeVisible();
		await expect(hint).toContainText("staff alerts");
		await page.getByText("Instance status", {exact: true}).tap();
		await expect(hint).toBeHidden();
		await expect(page.getByRole("button", {name: "About Discord channel access"})).toBeVisible();
		const regular = routeCheckbox(page, "Instance status", "Regular");
		const maintenance = routeCheckbox(page, "Instance status", "Maintenance");
		await page.locator("label", {has: regular}).tap();
		await expect(regular).toBeChecked();
		await expect(maintenance).toBeChecked();
		await page.locator("label", {has: maintenance}).tap();
		await expect(maintenance).not.toBeChecked();
		await expect(regular).toBeChecked();
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	});
});

test("channel heading and chat controls align with notification checkboxes across widths", async ({page}) => {
	await openDashboard(page);
	const heading = page.locator(".cr-channel-title");
	await expect(heading).toBeVisible();
	for (const width of [1040, 670, 550, 390, 320]) {
		await page.setViewportSize({width, height: 960});
		if (width === 390) {
			const label = await page.getByRole("heading", {name: /Player chat/}).boundingBox();
			const controls = await page.getByRole("group", {name: "Player chat direction"}).boundingBox();
			expect(label.x).toBeCloseTo(controls.x, 0);
			expect(controls.width).toBeCloseTo((await page.locator(".cr-chat-direction").boundingBox()).width, 0);
		} else if (width === 1040) {
			const row = await page.locator(".cr-chat-direction").boundingBox();
			const notice = await page.locator(".cr-notice").first().boundingBox();
			expect(row.height).toBeLessThanOrEqual(notice.height + 1);
		}
		const group = page.getByRole("group", {name: "Instance status", exact: true});
		const notice = await group.boundingBox();
		const title = await heading.boundingBox();
		expect(title.x + title.width / 2).toBeCloseTo(notice.x + notice.width / 2, 0);
		const chat = await page.getByRole("group", {name: "Player chat direction"}).boundingBox();
		expect(chat.x).toBeCloseTo(notice.x, 0);
		expect(chat.width).toBeCloseTo(notice.width, 0);
		await expect(group.getByText(/^Maintenance/)).toBeVisible();
		expect(await group.locator("small").first().evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
	}
});

for (const width of [1040, 390]) {
	test(`review shows actual destinations for Both and skips empty channels at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 960});
		await openDashboard(page);
		await page.getByRole("button", {name: "Reset Dev Two to default"}).click();
		await clearPicker(page, "Discord channel for Default");
		await routeCheckbox(page, "Instance status", "Regular").check();
		const save = page.getByRole("button", {name: "Apply"});
		await save.click();
		const review = page.getByRole("dialog");
		const delivery = deliverySummary(review);
		await expect(review.getByRole("row", {name: /Destination Maintenance Both/})).toBeVisible();
		await expect(delivery).not.toContainText(/Dev One|Dev Two|Multiple channels/);
		await expect(delivery).toContainText("Regular channel missing");
		await expect(delivery.getByText("#operations", {exact: true})).toHaveCount(1);
		await expect(delivery).not.toContainText("#chat");
		await expect(delivery).not.toContainText("Nothing will be sent");
		expect(await review.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
		await review.getByText("Back to editing").click();
		await clearPicker(page, "Maintenance channel for Default");
		await save.click();
		await expect(delivery).toContainText("Nothing will be sent");
		await expect(delivery).not.toContainText("#operations");
		await review.getByText("Back to editing").click();
		await page.getByText("Revert").click();
		await expect(page.locator(".change-review")).toHaveCount(0);
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	});
}

test("review distinguishes per-instance plugin routes, default host routes and disabled alerts", async ({page}) => {
	await openDashboard(page, "provider");
	await pluginToggle(page, "surface export").click();
	await routeCheckbox(page, "Surface export finished", "Regular").check();
	await routeCheckbox(page, "Surface export finished", "Maintenance").check();
	await routeCheckbox(page, "Host connections", "Regular").check();
	await routeCheckbox(page, "Research Complete", "Regular").click();
	await page.getByRole("button", {name: "Apply"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog.getByRole("row", {name: /surface_export.export_finished Off Both/})).toBeVisible();
	await expect(dialog.getByRole("row", {name: /Host connections · Destination Maintenance Both/})).toBeVisible();
	await expect(dialog.getByRole("row", {name: /Research Complete On Off/})).toBeVisible();
	await expect(deliverySummary(dialog)).toHaveText("Multiple channels");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("a host alert uses only the default channel, even when instances have overrides", async ({page}) => {
	await openDashboard(page);
	await page.getByLabel("Host connections · Maintenance", {exact: true}).click();
	await page.getByLabel("Host connections · Regular", {exact: true}).click();
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(deliverySummary(page.getByRole("dialog"))).toHaveText("#chat");
});

test("turning a notice off needs only its comparison", async ({page}) => {
	await openDashboard(page);
	await page.getByLabel("Research Complete · Regular", {exact: true}).click();
	await page.getByRole("button", {name: "Apply"}).click();
	const dialog = page.getByRole("dialog", {name: "Review 1 change"});
	await expect(dialog.getByRole("row", {name: /Research Complete On Off/})).toBeVisible();
	await expect(dialog.locator("tbody tr")).toHaveCount(1);
	await expect(deliverySummary(dialog)).toHaveCount(0);
});

for (const scenario of ["no-instances", "hidden-instances"]) {
	test(`the review avoids promising delivery or silence for ${scenario}`, async ({page}) => {
		await openDashboard(page, scenario);
		await page.getByLabel("Instance status · Regular", {exact: true}).click();
		await page.getByRole("button", {name: "Apply"}).click();
		const summary = deliverySummary(page.getByRole("dialog"));
		await expect(summary).toHaveText("No instance routes to preview");
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	});
}

test("an active route and two missing channels are reported together", async ({page}) => {
	await openDashboard(page);
	await clearPicker(page, "Maintenance channel for Default");
	await clearPicker(page, "Discord channel for Default");
	await routeCheckbox(page, "Instance status", "Regular").check();
	await page.getByRole("button", {name: "Apply"}).click();
	const summary = deliverySummary(page.getByRole("dialog"));
	await expect(summary).toContainText("#outpost");
	await expect(summary).toContainText("Some channels missing");
	await expect(summary).not.toContainText("Nothing will be sent");
});

for (const [scenario, label] of [
	["missing-regular", "Check maintenance channel access"], ["provider-defaults", "#operations"],
]) {
	test(`a skipped maintenance route remains visible and accessible alongside ${label}`, async ({page}) => {
		await openDashboard(page, scenario);
		const server = page.getByRole("combobox", {name: "Discord server for Dev Two"});
		await server.press("ArrowDown");
		await server.fill("200000000000000002");
		await page.getByText("#lunar-chat", {exact: true}).click();
		const box = routeCheckbox(page, "Instance status", "Maintenance");
		const row = page.locator(".cr-notice", {has: box});
		await expect(row).toContainText(label);
		await expect(row).toContainText("Maintenance channel skipped for Dev Two");
		await expect(box).toHaveAccessibleDescription(`${label} Maintenance channel skipped for Dev Two`);
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	});
}

test("choosing a new server without a channel marks inherited maintenance as skipped", async ({page}) => {
	await openDashboard(page);
	const maintenance = routeCheckbox(page, "Instance status", "Maintenance");
	await expect(maintenance).toHaveAccessibleDescription("#operations");
	await page.getByRole("combobox", {name: "Discord server for Dev Two"}).press("ArrowDown");
	await page.locator(".ant-select-item-option").filter({hasText: "Lunar"}).click();
	const warning = "Maintenance channel skipped for Dev Two";
	const row = page.locator(".cr-notice", {has: maintenance});
	await expect(row.getByText(warning, {exact: true})).toBeVisible();
	await expect(maintenance).toHaveAccessibleDescription(`#operations ${warning}`);
});

test("clearing maintenance shows an empty picker even when Discord refused the regular channel", async ({page}) => {
	await openDashboard(page, "missing-regular");
	const maintenance = routeCheckbox(page, "Instance status", "Maintenance");
	await expect(maintenance).toHaveAccessibleDescription("#operations Check maintenance channel access");
	await clearPicker(page, "Maintenance channel for Default");
	const row = page.locator(".cr-notice", {has: maintenance});
	await expect(row.getByText("No Channel Selected", {exact: true})).toBeVisible();
	await expect(maintenance).toHaveAccessibleDescription("No Channel Selected");
	await expect(routeCheckbox(page, "Research Complete", "Regular"))
		.toHaveAccessibleDescription("#outpost Check regular channel access");
});

test("review shows a stale override as skipped when the default server changes", async ({page}) => {
	await openDashboard(page, "move");
	const server = page.getByRole("combobox", {name: "Discord server for Default"});
	await server.press("ArrowDown");
	await server.fill("200000000000000002");
	await page.getByText("#lunar-chat", {exact: true}).click();
	await expect(page.getByRole("row", {name: /Dev One/})).toContainText("#lunar-chat");
	const status = page.locator(".cr-notice").filter({has: routeCheckbox(page, "Instance status", "Regular")});
	await expect(status).toContainText("Maintenance channel skipped for Dev One");
	await expect(status.getByText("Channel skipped", {exact: true})).toBeVisible();
	await routeCheckbox(page, "Instance status", "Regular").check();
	await page.getByRole("button", {name: "Apply"}).click();
	const dialog = page.getByRole("dialog");
	const delivery = deliverySummary(dialog);
	await expect(dialog.getByRole("row", {name: /Chat channel.*#lunar-chat/})).toBeVisible();
	await expect(delivery).toContainText("Maintenance channel skipped or missing");
	await expect(delivery).not.toContainText("Maintenance channel missing");
	await expect(delivery).not.toContainText("#operations");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("review distinguishes unverified channels from empty routes", async ({page}) => {
	await openDashboard(page, "missing-both");
	await routeCheckbox(page, "Instance status", "Regular").check();
	await page.getByRole("button", {name: "Apply"}).click();
	const delivery = deliverySummary(page.getByRole("dialog"));
	await expect(delivery.getByText("Could not verify all channels")).toHaveCount(1);
	await expect(delivery).toContainText("#outpost");
	await expect(delivery).not.toContainText("Nothing will be sent");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("a missing regular destination allows presets without a popup", async ({page}) => {
	await openDashboard(page, "provider");
	await pluginToggle(page, "surface export").click();
	await clearPicker(page, "Discord channel for Default");
	// Host notices use the default. Other notices still have Dev Two's override.
	const host = routeCheckbox(page, "Host connections", "Regular");
	await expect(host).toBeEnabled();
	await expect(host).toHaveAccessibleDescription("No Channel Selected");
	const regular = routeCheckbox(page, "Research Complete", "Regular");
	await expect(regular).toHaveAccessibleDescription("#outpost No regular channel for Dev One");
	await page.getByRole("button", {name: "Reset Dev Two to default"}).click();
	for (const label of ["Research Complete", "Surface export finished"]) {
		const preset = routeCheckbox(page, label, "Regular");
		await expect(preset).toBeEnabled();
		await expect(preset).toHaveAccessibleDescription("No Channel Selected");
		await expect(routeCheckbox(page, label, "Maintenance")).toBeEnabled();
	}
	await regular.hover();
	await regular.focus();
	await page.clock.runFor(500);
	await expect(page.getByRole("tooltip")).toHaveCount(0);
	await expect(regular).toBeChecked();
	await regular.press("Space");
	await expect(regular).not.toBeChecked();
	const maintenance = routeCheckbox(page, "Research Complete", "Maintenance");
	await maintenance.check();
	await regular.check();
	await expect(regular).toBeChecked();
	await expect(maintenance).toBeChecked();
	await regular.uncheck();
	await expect(maintenance).toBeChecked();
	await page.getByText("Single channel", {exact: true}).click();
	await expect(regular).toBeEnabled();
	await expect(maintenance).toHaveCount(0);
	await page.setViewportSize({width: 320, height: 640});
	const detail = page.locator("label", {has: regular}).locator("small");
	await expect(detail).toHaveText("No Channel Selected");
	expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("notification labels follow draft channels and optional blanks stay neutral", async ({page}) => {
	await openDashboard(page);
	const status = "Instance status";
	const maintenance = routeCheckbox(page, status, "Maintenance");
	await expect(routeCheckbox(page, status, "Regular")).toHaveAccessibleDescription("Multiple channels");
	await expect(routeCheckbox(page, "Host connections", "Regular")).toHaveAccessibleDescription("#chat");
	await expect(maintenance).toHaveAccessibleDescription("#operations");
	await clearPicker(page, "Maintenance channel for Default");
	await expect(routingTable(page).locator(".ant-select-status-warning")).toHaveCount(0);
	await expect(maintenance).toHaveAccessibleDescription("No Channel Selected");
	await expect(maintenance).toBeEnabled();
	await expect(maintenance).toBeChecked();
	await expect(page.getByText("No channel set", {exact: true})).toHaveCount(0);
	// An empty destination stays neutral without dimming the working side.
	const card = control => page.locator("label", {has: control});
	const regular = routeCheckbox(page, "Player deaths", "Regular");
	await expect(card(regular)).toHaveCSS("border-top-color", blue);
	await expect(card(maintenance)).toHaveCSS("border-top-color", "rgb(133, 140, 151)");
	const preset = routeCheckbox(page, "Player deaths", "Maintenance");
	await preset.check();
	await expect(card(preset)).toHaveCSS("border-top-color", "rgb(133, 140, 151)");
	await expect(card(regular)).toHaveCSS("border-top-color", blue);
	await page.getByText("Revert").click();
	await expect(maintenance).toHaveAccessibleDescription("#operations");
	await expect(maintenance).toBeChecked();
	await expect(card(maintenance)).toHaveCSS("border-top-color", yellow);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("the center action saves both directions off and preserves single-channel routing choices", async ({page}) => {
	await openDashboard(page);
	await bothButton(page, "Player chat direction").click();
	await page.getByText("Single channel", {exact: true}).click();
	await expect(routeCheckbox(page, "Instance status", "Maintenance")).toHaveCount(0);
	await expect(page.locator(".cr-notice-heading").getByText("Both")).toHaveCount(0);
	await routeCheckbox(page, "Instance status", "Regular").click();
	await page.getByText("Separate maintenance channel", {exact: true}).click();
	await expect(routeCheckbox(page, "Instance status", "Maintenance")).not.toBeChecked();
	await page.getByRole("button", {name: "Apply"}).click();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.factorio_to_discord": "false", "chat_relay.discord_to_factorio": "false",
		"chat_relay.notify_instance_status": "false",
	});
});

test("direction buttons restore saved settings on discard and expose all four states", async ({page}) => {
	await openDashboard(page, "game-only");
	const group = page.getByRole("group", {name: "Player chat direction"});
	const game = group.getByRole("button", {name: "Factorio", exact: true});
	const discord = page.getByRole("button", {name: "Discord", exact: true});
	const status = page.locator(".cr-chat-direction").getByRole("status");
	const check = async (flow, fromGame, fromDiscord, label) => {
		await expect(group).toHaveAttribute("data-flow", flow);
		await expect(game).toHaveAttribute("aria-pressed", String(fromGame));
		await expect(discord).toHaveAttribute("aria-pressed", String(fromDiscord));
		await expect(status).toContainText(label);
		await expect(status).toBeVisible();
		await expect(status).toHaveCSS("clip-path", "none");
	};
	await check("right", true, false, "Factorio to Discord");
	await bothButton(page, "Player chat direction").press("Enter");
	await check("both", true, true, "Two-way chat");
	await discord.click();
	await check("left", false, true, "Discord to Factorio");
	await discord.click();
	await check("off", false, false, "Chat off");
	await expect(status).toHaveAccessibleDescription("Enabled notifications still go to Discord.");
	await expect(page.getByText("Enabled notifications still go to Discord.")).toBeVisible();
	await page.getByRole("button", {name: "Revert"}).click();
	await check("right", true, false, "Factorio to Discord");
	await expect(page.locator(".change-review")).toHaveCount(0);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("turning chat off keeps the controls in place above the notification reminder", async ({page}) => {
	await openDashboard(page);
	const center = bothButton(page, "Player chat direction");
	const offset = () => center.evaluate(button => (
		button.getBoundingClientRect().top - button.closest(".cr-chat-direction").getBoundingClientRect().top
	));
	for (const width of [320, 390, 670, 1040]) {
		await page.setViewportSize({width, height: 720});
		const top = await offset();
		await center.press("Space");
		await expect(center).toHaveAttribute("aria-pressed", "false");
		expect(await offset()).toBeCloseTo(top, 0);
		await center.press("Enter");
		await expect(center).toHaveAttribute("aria-pressed", "true");
	}
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("direction buttons stay disabled without controller write access", async ({page}) => {
	await openDashboard(page, "controller-reader");
	await expect(bothButton(page, "Player chat direction")).toBeDisabled();
	await expect(routeCheckbox(page, "Research Complete", "Regular")).toBeDisabled();
	await expect(routeCheckbox(page, "Research Complete", "Maintenance")).toBeDisabled();
	await expect(page.getByRole("button", {name: "Factorio", exact: true})).toBeDisabled();
	await expect(page.getByRole("button", {name: "Discord", exact: true})).toBeDisabled();
});

test("player chat can be turned off without changing any notifications", async ({page}) => {
	await openDashboard(page);
	const game = page.getByRole("button", {name: "Factorio", exact: true});
	const discord = page.getByRole("button", {name: "Discord", exact: true});
	await expect(game).toHaveAttribute("aria-pressed", "true");
	await expect(discord).toHaveAttribute("aria-pressed", "true");
	await discord.press("Space");
	await discord.press("Space");
	await expect(routeCheckbox(page, "Research Complete", "Regular")).toBeChecked();
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog")).toContainText("Factorio to Discord");
	await expect(page.getByRole("dialog")).toContainText("Discord to Factorio");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.factorio_to_discord": "false", "chat_relay.discord_to_factorio": "false",
	});
});

test("a stale destination cannot turn a maintenance-only alert into Both", async ({page}) => {
	await openDashboard(page, "destination-conflict");
	const maintenance = routeCheckbox(page, "Research Complete", "Maintenance");
	await maintenance.check();
	await routeCheckbox(page, "Research Complete", "Regular").uncheck();
	await expect(routeCheckbox(page, "Research Complete", "Regular")).not.toBeChecked();
	await page.getByRole("button", {name: "Apply"}).click();
	await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
	await expect(routingTable(page).getByText("#operations", {exact: true})).toHaveCount(4);
	await expect(page.getByRole("dialog")).toContainText("Maintenance");
	await page.getByText("Confirm save").click();
	await expect(page.getByRole("alert")).toContainText("Changed since your review");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();

	await expect(maintenance).toBeChecked();
	await expect(routeCheckbox(page, "Research Complete", "Regular")).not.toBeChecked();
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog").getByRole("row", {name: "Research Complete · Destination Both Maintenance"}))
		.toBeVisible();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.maintenance_research_finished": "true", "chat_relay.both_research_finished": "false",
	});
});

test("two admins who each keep a different chat direction cannot turn off both", async ({page}) => {
	await openDashboard(page, "chat-conflict");
	const [game, discord] = ["Factorio", "Discord"].map(name => page.getByRole("button", {name, exact: true}));
	await game.click(); // Keeps only this side. The other admin keeps only Discord.
	await page.getByRole("button", {name: "Apply"}).click();
	await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
	await page.getByText("Confirm save").click();
	await expect(page.getByRole("alert")).toContainText("Factorio to Discord");
	await expect(game).toHaveAttribute("aria-pressed", "true");
	await expect(discord).toHaveAttribute("aria-pressed", "false");
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog", {name: "Review 2 changes"})).toBeVisible();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.factorio_to_discord": "true", "chat_relay.discord_to_factorio": "false",
	});
});

test("plugin notices limit preserves dormant settings and explains recovery", async ({page}) => {
	await openDashboard(page, "provider-full");
	await pluginToggle(page, "surface export").click();
	await expect(routeCheckbox(page, "Surface export finished", "Regular")).toBeDisabled();
	await expect(routeCheckbox(page, "Surface export finished", "Maintenance")).toBeDisabled();
	await expect(page.getByText(/256 saved/)).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("plugin notices review distinguishes a remembered route from single-channel delivery", async ({page}) => {
	await openDashboard(page, "provider");
	await pluginToggle(page, "surface export").click();
	await routeCheckbox(page, "Surface export finished", "Maintenance").click();
	await page.getByText("Single channel", {exact: true}).click();
	await expect(routeCheckbox(page, "Surface export finished", "Maintenance")).toHaveCount(0);
	await page.getByRole("button", {name: "Apply"}).click();
	const review = page.getByRole("dialog");
	await expect(review).toContainText("Chat (Maintenance Only saved)");
	await expect(deliverySummary(review)).toHaveText("Multiple channels");
	await review.getByText("Back to editing").click();
	await page.getByRole("button", {name: "Reset Dev Two to default"}).click();
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(deliverySummary(review)).toHaveText("#chat");
});

test("plugin notices save patches only reviewed events, preserving another admin’s opt-out", async ({page}) => {
	await openDashboard(page, "provider-stale");
	await pluginToggle(page, "surface export").click();
	await routeCheckbox(page, "Surface export finished", "Regular").click();
	await page.getByRole("button", {name: "Apply"}).click();
	await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
	await expect(routingTable(page).getByText("#operations", {exact: true})).toHaveCount(4);
	await expect(page.getByRole("dialog")).not.toContainText("former.done");
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites?.["chat_relay.plugin_notifications"]))
		.toEqual({"surface_export.export_finished": {enabled: true, maintenance: false}});
});

test("plugin notices reject stale edits to the same event before any writes", async ({page}) => {
	await openDashboard(page, "provider-conflict");
	await pluginToggle(page, "surface export").click();
	await routeCheckbox(page, "Surface export finished", "Maintenance").click();
	await routeCheckbox(page, "Autosaves", "Maintenance").click();
	await page.getByRole("button", {name: "Apply"}).click();
	await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
	await expect(routingTable(page).getByText("#operations", {exact: true})).toHaveCount(4);
	await page.getByText("Confirm save").click();
	await expect(page.getByRole("alert")).toContainText("Review any remaining edits");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(routeCheckbox(page, "Surface export finished", "Regular")).not.toBeChecked();
});

test("a refused plugin edit can be reviewed against the new choice without reloading", async ({page}) => {
	await openDashboard(page, "provider-conflict");
	await pluginToggle(page, "surface export").click();
	await routeCheckbox(page, "Surface export finished", "Maintenance").click();
	const apply = page.getByRole("button", {name: "Apply"});
	await apply.click();
	await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
	await page.getByText("Confirm save").click();
	await expect(page.getByRole("alert")).toContainText("Plugin notifications changed");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await apply.click();
	await expect(page.getByRole("dialog").getByRole("row", {name: /surface_export.export_finished Off Both/}))
		.toBeVisible();
	await page.getByText("Confirm save").click();
	await expect(apply).toHaveCount(0);
	expect(await page.evaluate(() => window.controllerWrites["chat_relay.plugin_notifications"])).toEqual({
		"surface_export.export_finished": {enabled: true, maintenance: true, both: true},
	});
});

test("keeps mixed join and leave settings until each shared control is changed", async ({page}) => {
	await openDashboard(page, "mixed");
	const label = "Player joins and leaves";
	const maintenance = routeCheckbox(page, label, "Maintenance");
	await expect(maintenance).toHaveJSProperty("indeterminate", true);
	await expect(routeCheckbox(page, label, "Regular")).not.toBeChecked();
	await expect(page.locator(".change-review")).toHaveCount(0);
	await maintenance.click();
	await expect(maintenance).toBeChecked();
	await page.getByRole("button", {name: "Apply"}).click();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.notify_player_leaves": "true", "chat_relay.maintenance_player_leaves": "true",
		"chat_relay.both_player_leaves": "false",
	});
});

test("checking Regular preserves mixed maintenance delivery for joins and leaves", async ({page}) => {
	await openDashboard(page, "mixed");
	const label = "Player joins and leaves";
	const maintenance = routeCheckbox(page, label, "Maintenance");
	await routeCheckbox(page, label, "Regular").check();
	await expect(maintenance).toHaveJSProperty("indeterminate", true);
	await page.getByRole("button", {name: "Apply"}).click();
	const review = page.getByRole("dialog");
	const values = name => review.getByRole("row")
		.filter({has: page.getByRole("rowheader", {name})}).getByRole("cell");
	await expect(values(/Player joins · Destination/)).toHaveText(["Maintenance", "Both"]);
	await expect(values(/Player leaves/)).toHaveText(["Off", "On"]);
	await expect(review.getByRole("rowheader")).toHaveCount(2);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.notify_player_leaves": "true",
		"chat_relay.maintenance_player_joins": "true", "chat_relay.both_player_joins": "true",
	});
});

test("every event and destination has its own reviewed change", async ({page}) => {
	await openDashboard(page);
	const combined = labels.filter(label => !["Player joins", "Player leaves"].includes(label));
	for (const label of [...combined, "Player joins and leaves"]) {
		const maintenance = ["Instance status", "Host connections", "Autosaves"].includes(label);
		const next = routeCheckbox(page, label, maintenance ? "Regular" : "Maintenance");
		await next.click();
		if (label !== "Autosaves") {
			await routeCheckbox(page, label, maintenance ? "Maintenance" : "Regular").uncheck();
			await next.click(); // Turn off while remembering the new destination.
		}
	}
	await page.getByRole("button", {name: "Apply"}).click();
	const review = page.getByRole("dialog", {name: `Review ${labels.length * 2} changes`});
	await expect(review.getByRole("rowheader")).toHaveCount(labels.length * 2);
	for (const label of labels) {
		await expect(review.getByRole("rowheader").filter({hasText: label})).toHaveCount(2);
		const enabled = label === "Autosaves" ? "Off On" : "On Off";
		const routed = ["Instance status", "Host connections", "Autosaves"].includes(label)
			? "Maintenance Regular" : "Regular Maintenance";
		await expect(review.getByRole("row", {name: `Controller ${label} ${enabled}`, exact: true})).toBeVisible();
		await expect(review.getByRole("row", {
			name: `Controller ${label} · Destination ${routed}`, exact: true,
		})).toBeVisible();
	}
	await review.getByText("Back to editing").click();
	await page.getByText("Revert").click();
	await expect(page.locator(".change-review")).toHaveCount(0);
});

test("a plugin's default turns its event on until an admin turns it off", async ({page}) => {
	for (const width of [1040, 390]) {
		await page.setViewportSize({width, height: 900});
		await openDashboard(page, "provider-defaults");
		await pluginToggle(page, "guard").click();
		const joined = routeCheckbox(page, "Joined", "Regular");
		const griefing = page.locator(".cr-notice", {hasText: "Griefing found"});
		await expect(joined).toBeChecked();
		await expect(routeCheckbox(page, "Griefing found", "Maintenance")).toBeChecked();
		// Without its own channel, a message for moderators would go to regular chat.
		await page.getByText("Single channel", {exact: true}).click();
		await expect(griefing).toContainText("For moderators. Starts once maintenance has its own channel.");
		await page.getByRole("button", {name: "Revert"}).click();
		await expect(griefing).not.toContainText("For moderators");

		// Back to the default is no change at all.
		await joined.click();
		await joined.click();
		await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
		await joined.click();
		await page.getByRole("button", {name: "Apply"}).click();
		const row = page.getByRole("dialog").getByRole("row", {name: /Plugin notifications guard\.joined/});
		await expect(row).toContainText("Chat");
		await expect(row).toContainText("Off");
		await page.getByText("Confirm save").click();
		await expect.poll(() => page.evaluate(() => window.controllerWrites?.["chat_relay.plugin_notifications"]))
			.toEqual({"guard.joined": {enabled: false, maintenance: false}});
	}
});

test("the mode switch distinguishes both channels from maintenance only", async ({page}) => {
	await openDashboard(page);
	await routeCheckbox(page, "Autosaves", "Maintenance").check();
	await routeCheckbox(page, "Autosaves", "Regular").check();
	const apply = page.getByRole("button", {name: "Apply"});
	const dialog = page.getByRole("dialog");
	const confirm = dialog.getByRole("button", {name: "Confirm save"});
	await apply.click();
	await confirm.click();
	await expect(apply).toBeHidden();
	await page.getByText("Single channel", {exact: true}).click();
	await apply.click();
	await confirm.click();
	await expect(apply).toBeHidden();
	await page.getByText("Separate maintenance channel", {exact: true}).click();
	for (const side of ["Regular", "Maintenance"]) {
		await expect(routeCheckbox(page, "Autosaves", side)).toBeChecked();
	}
	await apply.click();
	const row = dialog.getByRole("row", {name: /Separate maintenance channel/});
	await expect(row).toContainText("Routes Instance status, Host connections to maintenance only.");
	await expect(row).toContainText("Routes Autosaves to both channels.");
	await expect(dialog.locator("tbody tr")).toHaveCount(1);
	await dialog.getByRole("button", {name: "Back to editing"}).click();
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(page.getByRole("radio", {name: "Single channel"})).toBeChecked();
});

test("reviewing a mode change again keeps a newly enabled staff alert", async ({page}) => {
	await openDashboard(page, "late-autosave-enabled");
	await page.getByText("Single channel", {exact: true}).click();
	const apply = page.getByRole("button", {name: "Apply"});
	const dialog = page.getByRole("dialog");
	const confirm = dialog.getByRole("button", {name: "Confirm save"});
	await apply.click();
	await expect(dialog).not.toContainText("Autosaves");
	await confirm.click();
	await expect(page.getByRole("alert")).toContainText("Changed since your review: Autosaves");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await apply.click();
	await expect(dialog.getByRole("row", {name: /Separate maintenance channel/})).toContainText("Autosaves");
	await expect(dialog.locator("tbody tr")).toHaveCount(1);
	await confirm.click();
	await expect(apply).toBeHidden();
	expect(await page.evaluate(() => window.controllerWrites))
		.toEqual({"chat_relay.separate_maintenance_channel": "false"});
});

for (const timing of ["conflict", "late", "offline"]) {
	test(`switching to one channel rechecks a newly explicit maintenance alert ${timing}`, async ({page}) => {
		const offline = timing === "offline";
		if (offline) { await page.addInitScript(() => { window.pluginEventsOffline = true; }); }
		await openDashboard(page, `provider-defaults-${offline ? "conflict" : timing}`);
		await page.getByText("Single channel", {exact: true}).click();
		const apply = page.getByRole("button", {name: "Apply"});
		const dialog = page.getByRole("dialog");
		const row = dialog.getByRole("row", {name: /Plugin notifications guard\.griefing/});
		const confirm = dialog.getByRole("button", {name: "Confirm save"});
		await apply.click();
		if (offline) {
			await expect(dialog).toContainText("Plugin list unavailable");
		} else {
			await expect(row).toContainText("Waits for a maintenance channel");
		}
		await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
		await confirm.click();
		await expect(page.getByRole("alert")).toContainText("Changed since your review: Plugin notifications.");
		expect(await page.evaluate(() => window.saveAttempts ?? 0)).toBe(timing === "late" ? 1 : 0);
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
		await apply.click();
		await expect(row.getByRole("cell")).toHaveText(["Maintenance", "Chat"]);
		await expect(deliverySummary(dialog)).toContainText("Multiple channels");
		await confirm.click();
		await expect(apply).toBeHidden();
		expect(await page.evaluate(() => window.controllerWrites))
			.toEqual({"chat_relay.separate_maintenance_channel": "false"});
	});
}

test("a default that waits for a maintenance channel can be refused and is reviewed when it starts", async ({page}) => {
	for (const width of [1040, 390]) {
		await page.setViewportSize({width, height: 900});
		await openDashboard(page, "provider-defaults-single");
		await pluginToggle(page, "guard").click();
		const griefing = page.locator(".cr-notice", {hasText: "Griefing found"});
		const review = page.getByRole("dialog").getByRole("row", {name: /Plugin notifications guard\.griefing/});
		await expect(griefing).toContainText("Starts once maintenance has its own channel.");
		await page.getByText("Separate maintenance channel", {exact: true}).click();
		await page.getByRole("button", {name: "Apply"}).click();
		await expect(review).toContainText("Waits for a maintenance channel");
		await expect(review).toContainText("Maintenance");
		await page.getByRole("dialog").getByRole("button", {name: "Back to editing"}).click();
		await page.getByRole("button", {name: "Revert"}).click();

		// On and Off again is still a refusal, although it looks like the start.
		for (const refuse of [
			() => page.getByRole("button", {name: "Keep Griefing found off"}).click(),
			async () => {
				await routeCheckbox(page, "Griefing found", "Regular").click();
				await routeCheckbox(page, "Griefing found", "Regular").click();
			},
		]) {
			await refuse();
			await expect(griefing).not.toContainText("Starts once");
			await page.getByText("Separate maintenance channel", {exact: true}).click();
			await expect(routeCheckbox(page, "Griefing found", "Maintenance")).not.toBeChecked();
			await page.getByRole("button", {name: "Revert"}).click();
		}
	}
});

test("with every place taken, a default can still be turned off and back on", async ({page}) => {
	await openDashboard(page, "provider-defaults-full");
	await pluginToggle(page, "guard").click();
	const regular = routeCheckbox(page, "Griefing found", "Regular");
	const maintenance = routeCheckbox(page, "Griefing found", "Maintenance");
	// Another route needs a place of its own.
	await expect(regular).toBeDisabled();
	await expect(regular).not.toBeChecked();
	await expect(maintenance).toBeChecked();
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);

	await maintenance.click();
	await expect(maintenance).not.toBeChecked();
	await maintenance.click();
	await expect(maintenance).toBeChecked();
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
	await maintenance.click();
	await page.getByRole("button", {name: "Apply"}).click();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites?.["chat_relay.plugin_notifications"]))
		.toEqual({"guard.griefing": {enabled: false, maintenance: false}});
});

test("a single channel turns a default for both places back on when every place is taken", async ({page}) => {
	await openDashboard(page, "provider-defaults-full-single");
	await pluginToggle(page, "guard").click();
	const button = routeCheckbox(page, "Griefing found", "Regular");
	await expect(button).toBeChecked();
	await button.click();
	await expect(button).not.toBeChecked();
	await button.click();
	await expect(button).toBeChecked();
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
});

test("a plugin default for both can still be disabled with all 256 places taken", async ({page}) => {
	await openDashboard(page, "provider-defaults-full-both");
	await pluginToggle(page, "guard").click();
	const joined = routeCheckbox(page, "Joined", "Regular");
	await joined.uncheck();
	await joined.check();
	await expect(joined).toBeChecked();
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
	const notice = page.locator(".cr-notice", {hasText: "Griefing found"});
	const boxes = notice.getByRole("checkbox");
	await expect(boxes).toHaveCount(2);
	for (const box of await boxes.all()) {
		await expect(box).toBeChecked();
		await expect(box).toBeDisabled();
	}
	const turnOff = notice.getByRole("button", {name: "Turn off both"});
	await turnOff.click();
	for (const box of await boxes.all()) { await expect(box).not.toBeChecked(); }
	await notice.getByRole("button", {name: "Restore both"}).click();
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
	await turnOff.click();
	await page.getByRole("button", {name: "Apply"}).click();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites?.["chat_relay.plugin_notifications"]))
		.toEqual({"guard.griefing": {enabled: false, maintenance: false}});
});
