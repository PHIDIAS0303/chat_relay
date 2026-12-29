import {test, expect} from "@playwright/test";
import {labels, routingTable, openDashboard, clearPicker, routeButton, bothButton, pluginToggle} from "./helpers.js";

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
		await routeButton(page, label, "Maintenance").click();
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
			? page.getByRole("button", {name: side, exact: true}) : routeButton(page, label, side);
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
		await routeButton(page, label, side).click();
		await page.getByRole("button", {name: "Apply"}).click();
		await expect(deliverySummary(page.getByRole("dialog"))).toBeVisible();
		await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
		await page.getByText("Confirm save").click();
		if (changed) {
			await expect(page.getByRole("alert")).toContainText(`Changed since your review: ${changed}.`);
			expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
			await expect(page.getByRole("button", {name: "Revert"})).toBeEnabled();
			await expect(routeButton(page, label, side)).toHaveAttribute("aria-pressed", "true");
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
		const center = bothButton(page, label);
		await center.click();
		await center.click();
		await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
		const regular = routeButton(page, label, "Regular");
		await regular.click();
		await regular.click();
		await expect(page.locator(".change-review")).toHaveCount(0);
	}
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("adding the opposite side selects Both and choosing from Both saves only that side", async ({page}) => {
	await openDashboard(page, "provider");
	await pluginToggle(page, "surface export").click();
	const chat = "Player chat direction";
	const game = page.getByRole("button", {name: "Factorio", exact: true});
	const discord = page.getByRole("button", {name: "Discord", exact: true});
	const research = "Research Complete";
	const plugin = "Surface export finished";
	for (const [label, left, right] of [
		[chat, game, discord],
		[research, routeButton(page, research, "Regular"), routeButton(page, research, "Maintenance")],
		[plugin, routeButton(page, plugin, "Regular"), routeButton(page, plugin, "Maintenance")],
	]) {
		const group = page.getByRole("group", {name: label, exact: true});
		const center = bothButton(page, label);
		const select = async (button, expected) => {
			await button.click();
			await expect(group).toHaveAttribute("data-selected", expected);
			await expect(left).toHaveAttribute("aria-pressed", String(["both", "left"].includes(expected)));
			await expect(right).toHaveAttribute("aria-pressed", String(["both", "right"].includes(expected)));
		};
		if (label !== chat) { await select(center, "both"); }
		await select(right, "right");
		await select(left, "both");
		await select(left, "left");
		await select(right, "both");
		await select(left, "left");
		await select(left, "off");
		await select(right, "right");
		await select(right, "off");
		await select(center, "both");
		await select(right, "right");
		await expect(group).toHaveAttribute("data-flow", label === chat ? "left" : "right");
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

test("center button toggles both sides together, including from partial, without writing", async ({page}) => {
	await openDashboard(page, "provider");
	await pluginToggle(page, "surface export").click();
	for (const name of ["Player chat direction", "Instance status", "Research Complete", "Surface export finished"]) {
		const center = bothButton(page, name);
		const group = page.getByRole("group", {name, exact: true});
		if (name === "Player chat direction") { await group.getByText("Factorio").click(); }
		await center.press("Enter");
		await expect(group).toHaveAttribute("data-flow", "both");
		await expect(center).toHaveAttribute("aria-pressed", "true");
		await expect(center).toHaveCSS("border-left-color", "rgb(88, 214, 154)");
		await expect(center).toHaveCSS("border-right-color", "rgb(88, 214, 154)");
		await center.press("Space");
		await expect(group).toHaveAttribute("data-flow", "off");
		await center.click();
		await expect(group).toHaveAttribute("data-flow", "both");
	}
	await page.getByText("Revert").click();
	await expect(page.locator(".change-review")).toHaveCount(0);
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
	await expect(routeButton(page, "Instance status", "Maintenance")).toHaveAttribute("aria-pressed", "true");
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
		await page.locator(".cr-channel-labels").getByText("Regular", {exact: true}).tap();
		await expect(hint).toBeHidden();
		await expect(page.getByRole("button", {name: "About Discord channel access"})).toBeVisible();
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	});
});

test("Both heading and chat controls align with notification buttons across widths", async ({page}) => {
	await openDashboard(page);
	const heading = page.locator(".cr-notice-heading").getByText("Both", {exact: true});
	await expect(heading).toBeVisible();
	for (const width of [1040, 670, 550, 390]) {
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
		const notice = await bothButton(page, "Instance status").boundingBox();
		const title = await heading.boundingBox();
		expect(title.x + title.width / 2).toBeCloseTo(notice.x + notice.width / 2, 0);
		const chat = await bothButton(page, "Player chat direction").boundingBox();
		expect(chat.x).toBeCloseTo(notice.x, 0);
		const dimensions = async name => {
			const box = await page.getByRole("group", {name, exact: true}).boundingBox();
			return [box.x, box.width, box.height];
		};
		expect(await dimensions("Player chat direction")).toEqual(await dimensions("Instance status"));
	}
});

for (const width of [1040, 390]) {
	test(`review shows actual destinations for Both and skips empty channels at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 960});
		await openDashboard(page);
		await page.getByRole("button", {name: "Reset Dev Two to default"}).click();
		await clearPicker(page, "Discord channel for Default");
		await routeButton(page, "Instance status", "Regular · No Channel Selected").click();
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
	await bothButton(page, "Surface export finished").click();
	await bothButton(page, "Host connections").click();
	await routeButton(page, "Research Complete", "Regular").click();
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

test("an enabled alert with no instances does not promise delivery to the default", async ({page}) => {
	await openDashboard(page, "no-instances");
	await page.getByLabel("Instance status · Regular", {exact: true}).click();
	await page.getByRole("button", {name: "Apply"}).click();
	const summary = deliverySummary(page.getByRole("dialog"));
	await expect(summary).toHaveText("No instances. Nothing will be sent.");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("review shows a stale override as skipped when the default server changes", async ({page}) => {
	await openDashboard(page, "move");
	const server = page.getByRole("combobox", {name: "Discord server for Default"});
	await server.press("ArrowDown");
	await server.fill("200000000000000002");
	await page.getByText("#lunar-chat", {exact: true}).click();
	await expect(page.getByRole("row", {name: /Dev One/})).toContainText("#lunar-chat");
	const status = page.locator(".cr-notice").filter({has: bothButton(page, "Instance status")});
	await expect(status).toContainText("Maintenance channel skipped for Dev One");
	await expect(status.getByText("Channel skipped", {exact: true})).toBeVisible();
	await bothButton(page, "Instance status").click();
	await page.getByRole("button", {name: "Apply"}).click();
	const dialog = page.getByRole("dialog");
	const delivery = deliverySummary(dialog);
	await expect(dialog.getByRole("row", {name: /Chat channel.*#lunar-chat/})).toBeVisible();
	await expect(delivery).toContainText("Maintenance channel skipped");
	await expect(delivery).not.toContainText("Maintenance channel missing");
	await expect(delivery).not.toContainText("#operations");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("review distinguishes unverified channels from empty routes", async ({page}) => {
	await openDashboard(page, "missing-both");
	await bothButton(page, "Instance status").click();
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
	const empty = (label, side) => routeButton(page, label, `${side} · No Channel Selected`);
	// Host notices use the default. Other notices still have Dev Two's override.
	await expect(empty("Host connections", "Regular")).toBeEnabled();
	await expect(routeButton(page, "Research Complete", "Regular")).toHaveText("#outpost");
	await page.getByRole("button", {name: "Reset Dev Two to default"}).click();
	for (const label of ["Research Complete", "Surface export finished"]) {
		const regular = empty(label, "Regular");
		await expect(regular).toBeEnabled();
		await expect(regular).toHaveText("No Channel Selected");
		await expect(regular).toHaveAttribute("data-empty", "true");
		await expect(bothButton(page, label)).toBeEnabled();
		await expect(routeButton(page, label, "Maintenance")).toBeEnabled();
	}
	const research = "Research Complete";
	const regular = empty(research, "Regular");
	await regular.hover();
	await regular.focus();
	await page.clock.runFor(500);
	await expect(page.getByRole("tooltip")).toHaveCount(0);
	await expect(regular).toHaveAttribute("aria-pressed", "true");
	await regular.press("Space");
	await expect(regular).toHaveAttribute("aria-pressed", "false");
	await bothButton(page, research).click();
	await expect(regular).toHaveAttribute("aria-pressed", "true");
	const maintenance = routeButton(page, research, "Maintenance");
	await maintenance.click();
	await expect(maintenance).toHaveAttribute("aria-pressed", "true");
	await expect(regular).toHaveAttribute("aria-pressed", "false");
	await page.getByText("Single channel", {exact: true}).click();
	await expect(regular).toBeEnabled();
	await expect(bothButton(page, research)).toHaveCount(0);
	await page.setViewportSize({width: 320, height: 640});
	await expect.poll(() => regular.locator("span").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("notification labels follow draft channels and optional blanks stay neutral", async ({page}) => {
	await openDashboard(page);
	const status = "Instance status";
	await expect(routeButton(page, status, "Regular")).toHaveText("Multiple channels");
	await expect(routeButton(page, "Host connections", "Regular")).toHaveText("#chat");
	await expect(routeButton(page, status, "Maintenance")).toHaveText("#operations");
	await clearPicker(page, "Maintenance channel for Default");
	await expect(routingTable(page).locator(".ant-select-status-warning")).toHaveCount(0);
	const empty = routeButton(page, status, "Maintenance · No Channel Selected");
	await expect(empty).toHaveText("No Channel Selected");
	await expect(empty).toBeEnabled();
	await expect(empty).toHaveAttribute("aria-pressed", "true");
	await expect(bothButton(page, status)).toBeEnabled();
	await expect(page.getByText("No channel set", {exact: true})).toHaveCount(0);
	// Only an alert that uses the empty side turns grey. One with a working channel keeps its color.
	const outline = label => page.getByRole("group", {name: label, exact: true})
		.evaluate(el => getComputedStyle(el, "::after").borderColor);
	const arrow = label => bothButton(page, label);
	expect(await outline("Player deaths")).toBe("rgb(71, 157, 255)");
	await expect(arrow("Player deaths")).toHaveCSS("color", "rgb(139, 184, 234)");
	expect(await outline(status)).toBe("rgb(133, 140, 151)");
	await expect(arrow(status)).toHaveCSS("color", "rgb(161, 166, 173)");
	await arrow("Player deaths").click();
	expect(await outline("Player deaths")).toBe("rgb(133, 140, 151)");
	await page.getByText("Revert").click();
	await expect(routeButton(page, status, "Maintenance")).toHaveText("#operations");
	await expect(routeButton(page, status, "Maintenance")).toHaveAttribute("aria-pressed", "true");
	await expect(bothButton(page, status)).toBeEnabled();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("the center action saves both directions off and preserves single-channel routing choices", async ({page}) => {
	await openDashboard(page);
	await bothButton(page, "Player chat direction").click();
	await page.getByText("Single channel", {exact: true}).click();
	await expect(bothButton(page, "Instance status")).toHaveCount(0);
	await expect(page.locator(".cr-notice-heading").getByText("Both")).toHaveCount(0);
	await routeButton(page, "Instance status", "Regular").click();
	await page.getByText("Separate maintenance channel", {exact: true}).click();
	await expect(routeButton(page, "Instance status", "Maintenance")).toHaveAttribute("aria-pressed", "false");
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
	await expect(bothButton(page, "Research Complete")).toBeDisabled();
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
	await expect(routeButton(page, "Research Complete", "Regular")).toHaveAttribute("aria-pressed", "true");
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
	const maintenance = routeButton(page, "Research Complete", "Maintenance");
	await maintenance.click();
	await maintenance.click();
	await expect(routeButton(page, "Research Complete", "Regular")).toHaveAttribute("aria-pressed", "false");
	await page.getByRole("button", {name: "Apply"}).click();
	await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
	await expect(routingTable(page).getByText("#operations", {exact: true})).toHaveCount(4);
	await expect(page.getByRole("dialog")).toContainText("Maintenance");
	await page.getByText("Confirm save").click();
	await expect(page.getByRole("alert")).toContainText("Changed since your review");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();

	await expect(maintenance).toHaveAttribute("aria-pressed", "true");
	await expect(routeButton(page, "Research Complete", "Regular")).toHaveAttribute("aria-pressed", "false");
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
	await expect(routeButton(page, "Surface export finished", "Regular")).toBeDisabled();
	await expect(bothButton(page, "Surface export finished")).toBeDisabled();
	await expect(page.getByText(/256 saved/)).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("plugin notices review distinguishes a remembered route from single-channel delivery", async ({page}) => {
	await openDashboard(page, "provider");
	await pluginToggle(page, "surface export").click();
	await routeButton(page, "Surface export finished", "Maintenance").click();
	await page.getByText("Single channel", {exact: true}).click();
	await expect(bothButton(page, "Surface export finished")).toHaveCount(0);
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
	await routeButton(page, "Surface export finished", "Regular").click();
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
	await routeButton(page, "Surface export finished", "Maintenance").click();
	await routeButton(page, "Autosaves", "Maintenance").click();
	await page.getByRole("button", {name: "Apply"}).click();
	await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
	await expect(routingTable(page).getByText("#operations", {exact: true})).toHaveCount(4);
	await page.getByText("Confirm save").click();
	await expect(page.getByRole("alert")).toContainText("Review any remaining edits");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(routeButton(page, "Surface export finished", "Regular")).toHaveAttribute("aria-pressed", "false");
});

test("a refused plugin edit can be reviewed against the new choice without reloading", async ({page}) => {
	await openDashboard(page, "provider-conflict");
	await pluginToggle(page, "surface export").click();
	await routeButton(page, "Surface export finished", "Maintenance").click();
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
	const maintenance = routeButton(page, label, "Maintenance");
	await expect(maintenance).toHaveAttribute("aria-pressed", "mixed");
	await expect(routeButton(page, label, "Regular")).toHaveAttribute("aria-pressed", "false");
	await expect(page.locator(".change-review")).toHaveCount(0);
	await maintenance.click();
	await expect(maintenance).toHaveAttribute("aria-pressed", "true");
	await page.getByRole("button", {name: "Apply"}).click();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.notify_player_leaves": "true", "chat_relay.maintenance_player_leaves": "true",
		"chat_relay.both_player_leaves": "false",
	});
});

test("every event and destination has its own reviewed change", async ({page}) => {
	await openDashboard(page);
	const combined = labels.filter(label => !["Player joins", "Player leaves"].includes(label));
	for (const label of [...combined, "Player joins and leaves"]) {
		const maintenance = ["Instance status", "Host connections", "Autosaves"].includes(label);
		const next = routeButton(page, label, maintenance ? "Regular" : "Maintenance");
		await next.click();
		if (label !== "Autosaves") {
			await next.click(); // Both → the new destination only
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
		const joined = routeButton(page, "Joined", "Regular");
		const griefing = page.locator(".cr-notice", {hasText: "Griefing found"});
		await expect(joined).toHaveAttribute("aria-pressed", "true");
		await expect(routeButton(page, "Griefing found", "Maintenance")).toHaveAttribute("aria-pressed", "true");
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
				await routeButton(page, "Griefing found", "Regular").click();
				await routeButton(page, "Griefing found", "Regular").click();
			},
		]) {
			await refuse();
			await expect(griefing).not.toContainText("Starts once");
			await page.getByText("Separate maintenance channel", {exact: true}).click();
			await expect(routeButton(page, "Griefing found", "Maintenance")).toHaveAttribute("aria-pressed", "false");
			await page.getByRole("button", {name: "Revert"}).click();
		}
	}
});

test("with every place taken, a default can still be turned off and back on", async ({page}) => {
	await openDashboard(page, "provider-defaults-full");
	await pluginToggle(page, "guard").click();
	const regular = routeButton(page, "Griefing found", "Regular");
	const maintenance = routeButton(page, "Griefing found", "Maintenance");
	// Another route needs a place of its own.
	await regular.click();
	await expect(regular).toHaveAttribute("aria-pressed", "false");
	await expect(maintenance).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);

	await maintenance.click();
	await expect(maintenance).toHaveAttribute("aria-pressed", "false");
	await maintenance.click();
	await expect(maintenance).toHaveAttribute("aria-pressed", "true");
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
	const button = page.locator(".cr-panel").getByRole("button", {name: /^Griefing found/});
	await expect(button).toHaveAttribute("aria-pressed", "true");
	await button.click();
	await expect(button).toHaveAttribute("aria-pressed", "false");
	await button.click();
	await expect(button).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
});
