import {fileURLToPath} from "node:url";
import {test, expect} from "@playwright/test";

// A single pixel keeps proprietary game graphics out of the repository.
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const labels = [
	"Instance status", "Host connections", "Autosaves", "Player joins", "Player leaves", "Player kicks",
	"Player deaths", "Achievements", "Rocket launched", "Research Complete",
];
const previewCount = labels.length + 1; // Chat also has a preview.

const routingTable = page => page.getByRole("table", {name: "Channel routing"});

async function openDashboard(page, outage = "") {
	page.on("pageerror", error => { throw error; });
	// Serve only the built fixture in memory. No controller, Discord or external requests.
	await page.route("**/*", route => {
		const url = new URL(route.request().url());
		const file = url.pathname === "/" ? "/index.html" : url.pathname;
		if (url.hostname !== "dashboard.test" || !/^\/(index\.html|assets\/[\w-]+\.(js|css))$/.test(file)) {
			return route.abort();
		}
		return route.fulfill({path: fileURLToPath(new URL(`../dist/visual${file}`, import.meta.url))});
	});
	await page.clock.install({time: new Date("2026-12-09T08:05:03Z")});
	await page.goto(`/?outage=${outage}`);
	if (outage === "no-instances") {
		await expect(page.getByRole("row", {name: /Default/}).getByText("#chat", {exact: true})).toBeVisible();
		return;
	}
	await expect(routingTable(page).getByText("#outpost", {exact: true})).toBeVisible();
	if (!["missing-regular", "missing-both"].includes(outage)) {
		await expect(routingTable(page).getByText("#operations", {exact: true})).toHaveCount(3);
	}
}

async function clearPicker(page, name) {
	const picker = page.locator(".ant-select").filter({has: page.getByRole("combobox", {name, exact: true})});
	await picker.hover();
	await picker.locator(".ant-select-clear").click();
}

test("clearing a focused channel with Delete does not interrupt a search", async ({page}) => {
	await openDashboard(page);
	const picker = page.getByRole("combobox", {name: "Discord channel for Default"});
	await picker.fill("chat");
	await picker.press("Delete");
	await expect(page.locator(".change-review")).toHaveCount(0);
	await picker.press("Escape");
	await picker.press("Delete");
	await expect(page.getByRole("row", {name: /Default Clear/})).not.toContainText("#chat");
	await expect(page.getByRole("row", {name: /Default Clear/})).toContainText("#operations");
});

test("all routing fields use the server picker’s inline clear affordance only on their own values", async ({page}) => {
	await openDashboard(page);
	const row = page.getByRole("row", {name: /Default Clear/});
	await expect(row.locator(".ant-select .ant-select-clear")).toHaveCount(3);
	await expect(page.getByRole("row", {name: /Dev One/}).locator(".ant-select-clear")).toHaveCount(0);
	await expect(row.locator(".cr-channel-control > button")).toHaveCount(0);
});

for (const label of ["Research Complete", "Surface export finished"]) {
	test(`concurrent switch to single channel prevents a stale ${label} save`, async ({page}) => {
		await openDashboard(page, "provider-mode-conflict");
		await routeButton(page, label, "Maintenance").click();
		await page.getByRole("button", {name: "Apply"}).click();
		await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
		await page.getByText("Confirm save").click();
		await expect.poll(() => page.evaluate(() => window.saveError)).toContain("Reload");
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	});
}

test("clearing an inaccessible regular channel keeps the verified maintenance server", async ({page}) => {
	await openDashboard(page, "missing-regular");
	await clearPicker(page, "Discord channel for Default");
	await expect(page.getByRole("row", {name: /Default Clear/})).toContainText("#operations");
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog")).toContainText("Solar");
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.default_channel_id": "", "chat_relay.default_server_id": "100000000000000001",
	});
});

test("choosing a recovery server preserves maintenance when both channel lookups fail", async ({page}) => {
	await openDashboard(page, "missing-both");
	await clearPicker(page, "Discord channel for Default");
	await expect(page.getByRole("button", {name: "Apply"})).toBeDisabled();
	await expect(page.getByText(/Select a default server to keep maintenance/)).toBeVisible();
	await page.getByRole("combobox", {name: "Discord server for Default"}).press("ArrowDown");
	await page.locator(".ant-select-dropdown").getByText("Solar", {exact: true}).click();
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog")).toContainText("Solar");
	await expect(page.getByRole("dialog")).not.toContainText("Maintenance channel");
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.default_channel_id": "", "chat_relay.default_server_id": "100000000000000001",
	});
});

const routeButton = (page, label, side) => page.getByRole("button", {name: `${label} · ${side}`, exact: true});
const bothButton = (page, name) => page.getByRole("group", {name, exact: true})
	.getByRole("button", {name: "Toggle both", exact: true});

for (const [outage, label, side] of [
	["chat-conflict", "Player chat direction", "Game"],
	["autosave-conflict", "Autosaves", "Maintenance"],
	["join-conflict", "Player joins and leaves", "Regular"],
]) {
	test(`a concurrent edit to the selected ${label} blocks the entire save`, async ({page}) => {
		await openDashboard(page, outage);
		const button = side === "Game"
			? page.getByRole("button", {name: side, exact: true}) : routeButton(page, label, side);
		await button.click();
		await page.getByRole("button", {name: "Apply"}).click();
		await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
		await page.getByText("Confirm save").click();
		await expect.poll(() => page.evaluate(() => window.saveError ?? (window.controllerWrites ? "wrote" : "")))
			.toMatch(/Reload|wrote/);
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
		expect(await page.evaluate(() => window.saveError)).toContain("Reload");
	});
}

for (const [route, label, side, blocked] of [
	["default", "Autosaves", "Maintenance", true],
	["spaces-default", "Autosaves", "Maintenance", true],
	["instance", "Autosaves", "Regular", true],
	["aux", "Surface export finished", "Maintenance", true],
	["default", "Host connections", "Regular", true], // Adds Regular to Maintenance.
	["aux", "Autosaves", "Regular", false],
	["instance", "Host connections", "Regular", false],
]) {
	test(`confirm ${label} ${side} after ${route} route changes`, async ({page}) => {
		await openDashboard(page, `provider-route-${route}`);
		await routeButton(page, label, side).click();
		await page.getByRole("button", {name: "Apply"}).click();
		await expect(page.getByRole("dialog")).toContainText("After saving");
		await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
		await page.getByText("Confirm save").click();
		await expect.poll(() => page.evaluate(() => window.saveError ?? (window.controllerWrites ? "wrote" : "")))
			.toMatch(blocked ? /Reload|wrote/ : /^wrote$/);
		if (blocked) {
			expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
			expect(await page.evaluate(() => window.saveError)).toContain("Reload");
			await expect(page.getByRole("button", {name: "Revert"})).toBeEnabled();
			await expect(routeButton(page, label, side)).toHaveAttribute("aria-pressed", "true");
		} else {
			await expect(page.locator(".change-review")).toHaveCount(0);
		}
	});
}

test("rocket info explains the per-force launch milestones and save requirement", async ({page}) => {
	await openDashboard(page);
	await page.getByRole("button", {name: "About Rocket launched"}).focus();
	const tip = page.getByRole("tooltip");
	await expect(tip).toContainText("1, 2, 5, 10, 20, 50, 100, 200, 500, 1,000, 2,000, 5,000");
	await expect(tip).toContainText("per force");
	await expect(tip).toContainText("Requires save patching.");
});

test("turning originally disabled alerts on and off clears any transient destination", async ({page}) => {
	await openDashboard(page, "provider");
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
	const chat = "Player chat direction";
	const game = page.getByRole("button", {name: "Game", exact: true});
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
	for (const name of ["Player chat direction", "Instance status", "Research Complete", "Surface export finished"]) {
		const center = bothButton(page, name);
		const group = page.getByRole("group", {name, exact: true});
		if (name === "Player chat direction") { await group.getByText("Game").click(); }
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

test("Both heading and chat controls align with notification buttons across widths", async ({page}) => {
	await openDashboard(page);
	const heading = page.locator(".cr-notice-heading").getByText("Both", {exact: true});
	await expect(heading).toBeVisible();
	for (const width of [1040, 670, 550, 390]) {
		await page.setViewportSize({width, height: 960});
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
		await routeButton(page, "Instance status", "Regular").click();
		const save = page.getByRole("button", {name: "Apply"});
		await save.click();
		const review = page.getByRole("dialog");
		const delivery = review.getByRole("group", {name: "Instance status after saving"});
		await expect(review.getByRole("row", {name: /Destination Maintenance Both/})).toBeVisible();
		await expect(delivery).toContainText("Dev One, Dev Two");
		await expect(delivery).toContainText("No regular channel set");
		await expect(delivery.getByText("Solar / #operations")).toHaveCount(1);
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
	await bothButton(page, "Surface export finished").click();
	await bothButton(page, "Host connections").click();
	await routeButton(page, "Research Complete", "Regular").click();
	await page.getByRole("button", {name: "Apply"}).click();
	const group = name => page.getByRole("dialog").getByRole("group", {name: `${name} after saving`});
	const plugin = group("surface_export.export_finished");
	await expect(plugin).toContainText(/Dev One.*#chat.*#operations.*Dev Two.*#outpost.*#operations/s);
	const host = group("Host connections");
	await expect(host).toContainText(/Default.*#chat.*#operations/s);
	await expect(host).not.toContainText("#outpost");
	await expect(group("Research Complete")).toContainText("Nothing will be sent");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("review shows a stale override as skipped when the default server changes", async ({page}) => {
	await openDashboard(page, "move");
	const server = page.getByRole("combobox", {name: "Discord server for Default"});
	await server.press("ArrowDown");
	await server.fill("200000000000000002");
	await page.getByText("#lunar-chat", {exact: true}).click();
	await expect(page.getByRole("row", {name: /Dev One/})).toContainText("#lunar-chat");
	await bothButton(page, "Instance status").click();
	await page.getByRole("button", {name: "Apply"}).click();
	const delivery = page.getByRole("dialog").getByRole("group", {name: "Instance status after saving"});
	await expect(delivery).toContainText(/Dev One.*#lunar-chat.*Maintenance channel skipped/s);
	await expect(delivery).not.toContainText("#operations");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("review distinguishes unverified channels from empty routes", async ({page}) => {
	await openDashboard(page, "missing-both");
	await bothButton(page, "Instance status").click();
	await page.getByRole("button", {name: "Apply"}).click();
	const delivery = page.getByRole("dialog").getByRole("group", {name: "Instance status after saving"});
	await expect(delivery).toContainText("Could not verify");
	await expect(delivery).toContainText("#outpost");
	await expect(delivery).not.toContainText("Nothing will be sent");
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
	await expect(routeButton(page, status, "Maintenance")).toHaveText("Maintenance");
	await expect(page.getByText("No channel set", {exact: true})).toBeVisible();
	await page.getByText("Revert").click();
	await expect(routeButton(page, status, "Maintenance")).toHaveText("#operations");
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
	const game = page.getByRole("button", {name: "Game", exact: true});
	const discord = page.getByRole("button", {name: "Discord", exact: true});
	const check = async (flow, fromGame, fromDiscord) => {
		await expect(group).toHaveAttribute("data-flow", flow);
		await expect(game).toHaveAttribute("aria-pressed", String(fromGame));
		await expect(discord).toHaveAttribute("aria-pressed", String(fromDiscord));
	};
	await check("right", true, false);
	await bothButton(page, "Player chat direction").press("Enter");
	await check("both", true, true);
	await discord.click();
	await check("left", false, true);
	await discord.click();
	await check("off", false, false);
	await expect(page.getByRole("status").filter({hasText: "Enabled notifications"})).toBeVisible();
	await page.getByRole("button", {name: "Revert"}).click();
	await check("right", true, false);
	await expect(page.locator(".change-review")).toHaveCount(0);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("direction buttons stay disabled without controller write access", async ({page}) => {
	await openDashboard(page, "controller-reader");
	await expect(bothButton(page, "Player chat direction")).toBeDisabled();
	await expect(bothButton(page, "Research Complete")).toBeDisabled();
	await expect(page.getByRole("button", {name: "Game", exact: true})).toBeDisabled();
	await expect(page.getByRole("button", {name: "Discord", exact: true})).toBeDisabled();
});

test("player chat can be turned off without changing any notifications", async ({page}) => {
	await openDashboard(page);
	const game = page.getByRole("button", {name: "Game", exact: true});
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

test("clear only regular, keep server and maintenance, then save directions independently", async ({page}) => {
	await openDashboard(page);
	const row = page.getByRole("row", {name: /Default Clear/});
	await clearPicker(page, "Discord channel for Default");
	await expect(row).toContainText("Solar");
	await expect(row).toContainText("#operations");
	await page.getByRole("button", {name: "Discord", exact: true}).click();
	await expect(page.getByRole("button", {name: "Discord", exact: true})).toHaveAttribute("aria-pressed", "true");
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog")).toContainText("Default Discord server");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.default_channel_id": "", "chat_relay.default_server_id": "100000000000000001",
		"chat_relay.factorio_to_discord": "false",
	});
	await expect(row).toContainText("#operations");
});

test("choose a Discord thread and route both kinds of notification to both destinations", async ({page}) => {
	await openDashboard(page, "provider");
	await page.getByRole("combobox", {name: "Discord channel for Default"}).press("ArrowDown");
	await page.getByText("Build notes", {exact: true}).click();
	await bothButton(page, "Research Complete").click();
	await bothButton(page, "Surface export finished").click();
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog")).toContainText("Both");
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toMatchObject({
		"chat_relay.default_channel_id": "100000000000000009",
		"chat_relay.maintenance_research_finished": "true", "chat_relay.both_research_finished": "true",
		"chat_relay.plugin_notifications": {"surface_export.export_finished": {
			enabled: true, maintenance: true, both: true,
		}},
	});
});

test("maintenance-only routing rechecks permissions without a regular channel", async ({page}) => {
	await openDashboard(page, "operations");
	await clearPicker(page, "Discord channel for Default");
	await clearPicker(page, "Discord channel for Dev Two");
	const warnings = page.getByRole("button", {name: /Missing View Channel/});
	await page.clock.fastForward(61_000);
	await expect(warnings).toHaveCount(3);
	await page.clock.fastForward(61_000);
	await expect(warnings).toHaveCount(0);
});

test("default server can be saved on its own and cancel does not write", async ({page}) => {
	await openDashboard(page);
	await clearPicker(page, "Discord channel for Default");
	await clearPicker(page, "Maintenance channel for Default");
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog")).toContainText("Solar");
	await page.getByText("Back to editing").click();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByRole("button", {name: "Apply"}).click();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.default_channel_id": "", "chat_relay.default_server_id": "100000000000000001",
		"chat_relay.default_maintenance_channel_id": "",
	});
});

test("choose a new default server and maintenance thread with no regular channel", async ({page}) => {
	await openDashboard(page);
	await page.getByRole("button", {name: "Clear default channel"}).click();
	const server = page.getByRole("combobox", {name: "Discord server for Default"});
	await server.press("ArrowDown");
	await page.locator(".ant-select-dropdown").getByText("Solar", {exact: true}).click();
	// Flush rc-select's deferred focus return before moving to the next picker.
	await page.clock.runFor(1);
	await page.getByRole("combobox", {name: "Maintenance channel for Default"}).press("ArrowDown");
	await page.getByText("Build notes", {exact: true}).click();
	await page.getByRole("button", {name: "Apply"}).click();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.default_channel_id": "", "chat_relay.default_server_id": "100000000000000001",
		"chat_relay.default_maintenance_channel_id": "100000000000000009",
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
	await expect.poll(() => page.evaluate(() => window.saveError)).toContain("Reload");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("plugin notices limit preserves dormant settings and explains recovery", async ({page}) => {
	await openDashboard(page, "provider-full");
	await expect(routeButton(page, "Surface export finished", "Regular")).toBeDisabled();
	await expect(bothButton(page, "Surface export finished")).toBeDisabled();
	await expect(page.getByText(/256 saved/)).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("plugin notices review distinguishes a remembered route from single-channel delivery", async ({page}) => {
	await openDashboard(page, "provider");
	await routeButton(page, "Surface export finished", "Maintenance").click();
	await page.getByText("Single channel", {exact: true}).click();
	await expect(bothButton(page, "Surface export finished")).toHaveCount(0);
	await page.getByRole("button", {name: "Apply"}).click();
	const review = page.getByRole("dialog");
	await expect(review).toContainText("Chat (Maintenance Only saved)");
	const delivery = review.getByRole("group", {name: "surface_export.export_finished after saving"});
	await expect(delivery).toContainText("#chat");
	await expect(delivery).toContainText("#outpost");
	await expect(delivery).not.toContainText("#operations");
});

test("plugin notices save patches only reviewed events, preserving another admin’s opt-out", async ({page}) => {
	await openDashboard(page, "provider-stale");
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
	await routeButton(page, "Surface export finished", "Maintenance").click();
	await routeButton(page, "Autosaves", "Maintenance").click();
	await page.getByRole("button", {name: "Apply"}).click();
	await page.evaluate(() => window.dispatchEvent(new Event("other-admin")));
	await expect(routingTable(page).getByText("#operations", {exact: true})).toHaveCount(4);
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.saveError)).toContain("Reload");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(routeButton(page, "Surface export finished", "Regular")).toHaveAttribute("aria-pressed", "false");
});

test("emoji management works without an instance and keeps settings drafts", async ({page}) => {
	await openDashboard(page, "no-instances");
	const prefix = page.getByRole("textbox", {name: "In-game prefix"});
	await prefix.fill("[Team]");
	const emojis = page.getByRole("tab", {name: "Emojis"});
	await expect(emojis).toBeVisible();
	await emojis.click();
	const tab = page.getByRole("tabpanel", {name: "Emojis"});
	await tab.getByRole("button", {name: "Available to add"}).click();
	await expect(tab.getByRole("searchbox")).toBeVisible();
	await expect(tab.getByRole("combobox", {name: /Instance|Artwork source/})).toHaveCount(0);
	await expect(tab).toContainText("Pack 7");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(page.getByRole("table", {name: "Channel routing"})).toHaveCount(0);
	await tab.getByRole("checkbox", {name: "Iron plate"}).check();
	await page.getByRole("tab", {name: "Settings"}).click();
	await expect(prefix).toHaveValue("[Team]");
	await emojis.click();
	await expect(tab.getByRole("checkbox", {name: "Iron plate"})).toBeChecked();
	expect(await page.evaluate(() => window.controllerWrites ?? window.applied ?? window.review)).toBeUndefined();
});

test("Research Complete controls the announcement while artwork follows availability", async ({page}) => {
	await openDashboard(page, "partial");
	const toggle = routeButton(page, "Research Complete", "Regular");
	await expect(toggle).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByRole("switch", {name: /Show research icons|Research finished|Show quality badges/}))
		.toHaveCount(0);
	await toggle.click();
	await page.getByText("Extended preview").click();
	const row = page.getByRole("row", {name: /Research Complete/});
	await expect(row.locator("img")).toHaveJSProperty("naturalWidth", 1);
	await expect(row).toContainText("Mining productivity at level 6");
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("row", {name: "Controller Research Complete On Off"})).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.notify_research_finished": "false",
	});
});

for (const width of [1040, 390]) {
	test(`plugin notices preview and save only on confirmation at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 960});
		await openDashboard(page, "provider");
		const label = "Surface export finished";
		const toggle = routeButton(page, label, "Maintenance");
		await expect(toggle).toHaveAttribute("aria-pressed", "false");
		await page.getByText("Extended preview").click();
		const preview = page.getByRole("table", {name: "Discord preview"});
		await expect(preview.getByRole("row", {name: /Surface export finished/}))
			.toContainText("[Nauvis Hub] Surface export finished for Nauvis_7 *ok*");
		await toggle.click();
		await page.getByRole("button", {name: "Revert"}).click();
		await expect(toggle).toHaveAttribute("aria-pressed", "false");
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
		const template = page.getByLabel("Message template", {exact: true});
		await expect(template).toBeFocused();
		await expect.poll(() => clearsBar(template)).toBe(true);
		const preview = page.locator(".cr-dashboard summary");
		await preview.evaluate(el => window.scrollBy(0, el.getBoundingClientRect().top - (innerHeight - 50)));
		await page.keyboard.press("Tab");
		await expect(preview).toBeFocused();
		await expect.poll(() => clearsBar(preview)).toBe(true);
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
		const last = page.locator(".cr-dashboard button:enabled").last();
		await last.focus();
		const end = await last.boundingBox();
		expect(end.y + end.height).toBeLessThanOrEqual(bounds.y);
		await bar.getByText("Apply").click();
		await page.getByRole("button", {name: "Back to editing"}).click();
		await expect(prefix).toHaveValue("[test]");
		await bar.getByText("Revert").click();
		await expect(bar).toHaveCount(0);
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
		await page.getByRole("tab", {name: "Emojis"}).click();
		await expect(header.getByRole("button")).toHaveCount(0);
	});

	test(`dashboard at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 960});
		await openDashboard(page);
		await page.getByText("Extended preview").click();
		await expect(page.locator(".cr-extended").getByText("Both", {exact: true})).toHaveCount(0);
		await page.getByLabel("Timestamp format", {exact: true}).getByText("Discord", {exact: true}).click();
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
		const header = page.locator("header");
		await expect(header.getByRole("button")).toHaveText(["Manage bot"]);
		// Capture the full page from the top, regardless of which preview control scrolled into view.
		await page.evaluate(() => window.scrollTo(0, 0));
		await expect(page.getByRole("main")).toHaveScreenshot(`dashboard-${width}.png`);
	});
}

for (const [name, affected] of [["outpost", 1], ["operations", 3], ["chat", 2]]) {
	test(`${name} loses access and recovers without a reload`, async ({page}) => {
		await openDashboard(page, name);
		const routing = page.getByRole("table", {name: "Channel routing"});
		const warnings = routing.getByRole("button", {name: /Missing View Channel/});
		const height = (await routing.boundingBox()).height;
		await expect(warnings).toHaveCount(0);
		await page.clock.fastForward(61_000);
		await expect(warnings).toHaveCount(affected);
		await expect(routing.getByRole("cell").filter({has: page.getByRole("button", {name: /Missing View Channel/}),
			hasText: `#${name}`})).toHaveCount(affected);
		expect((await routing.boundingBox()).height).toBe(height);
		await page.clock.fastForward(61_000);
		await expect(warnings).toHaveCount(0);
		await expect(page.locator(".change-review")).toHaveCount(0);
	});
}

test("ping display updates the Chat preview and saves only after review", async ({page}) => {
	await openDashboard(page);
	await page.getByText("Extended preview").click();
	const preview = page.getByRole("table", {name: "Discord preview"});
	const chat = preview.getByRole("row", {name: /^Chat /});
	const raw = page.getByRole("radio", {name: "As typed"});
	const readable = page.getByRole("radio", {name: "Coordinates", exact: true});
	await expect(readable).toBeChecked();
	await expect(chat).toContainText("Copper is running low 📍 Nauvis (-23.5, 18)");
	await page.getByText("As typed", {exact: true}).click();
	await expect(chat).toContainText("Copper is running low [gps=-23.5,18,nauvis]");
	await expect(preview).not.toContainText("📍");
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(readable).toBeChecked();
	await page.getByText("As typed", {exact: true}).click();
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("row", {name: "Controller Ping coordinates Coordinates As typed"})).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.ping_coordinates": "as-typed",
	});
	await expect(raw).toBeChecked();
});

test("Map preview keeps the coordinates visible without fetching a map while editing", async ({page}) => {
	await openDashboard(page);
	await page.getByText("Extended preview").click();
	await page.getByLabel("Ping coordinates", {exact: true}).getByText("Map preview", {exact: true}).click();
	await expect(page.getByText(/Atlas adds a 64/)).toBeVisible();
	await expect(page.getByRole("row", {name: /^Chat /})).toContainText("Nauvis (-23.5, 18)");
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("row", {name: "Controller Ping coordinates Coordinates Map preview"})).toBeVisible();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites?.["chat_relay.ping_coordinates"]))
		.toBe("map-preview");
});

test("Pings Off keeps the chat text and leaves the timestamp choice alone", async ({page}) => {
	await openDashboard(page);
	await page.getByText("Extended preview").click();
	await page.getByText("UTC", {exact: true}).click();
	const pings = page.getByLabel("Ping coordinates", {exact: true});
	await pings.getByText("Off", {exact: true}).click();
	const chat = page.getByRole("row", {name: /^Chat /});
	await expect(chat).toContainText("08:05 - [Nauvis Hub]");
	await expect(chat).toContainText("Copper is running low");
	await expect(chat).not.toContainText(/📍|gps=|-23\.5/);
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("row", {name: "Controller Ping coordinates Coordinates Off"})).toBeVisible();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites?.["chat_relay.ping_coordinates"])).toBe("off");
	await expect(pings.getByRole("radio", {name: "Off"})).toBeChecked();
});

test("image status links to the Asset Library guide without changing settings", async ({page}) => {
	for (const [outage, status] of [
		["", "No catalog images"], ["partial", "Some images missing"],
		["exported", "Images available"], ["artwork", "Images unknown"],
	]) {
		await openDashboard(page, outage);
		const line = page.locator(".cr-status");
		await expect(line).toContainText(status);
		const guide = line.getByRole("link", {name: "Asset Library guide"});
		await expect(guide).toBeHidden();
		const trigger = line.getByRole("button", {name: status});
		await trigger.hover();
		await guide.hover();
		await expect(guide).toBeVisible();
		await expect(guide).toHaveAttribute("href",
			"https://github.com/PHIDIAS0303/chat_relay/blob/main/docs/item-icons.md#optional-clusterio-graphics");
		await expect(guide).toHaveAttribute("target", "_blank");
		await expect(guide).toHaveAttribute("rel", /noreferrer/);
		await trigger.focus();
		await page.keyboard.press("Tab");
		await expect(guide).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(guide).toBeHidden();
		expect(await page.evaluate(() => window.controllerWrites ?? window.applied)).toBeUndefined();
	}
});

test("reports partial exports and ignores the retired research artwork preference", async ({page}) => {
	await openDashboard(page, "partial");
	await page.getByRole("button", {name: "Some images missing"}).focus();
	const tip = page.getByRole("tooltip");
	await expect(tip).toContainText("Space");
	await expect(tip).not.toContainText(/Research icons|Achievement icons|303/);
	await page.getByText("Extended preview").click();
	const row = page.getByRole("row", {name: /Research Complete/});
	await expect(row.locator("img")).toHaveJSProperty("naturalWidth", 1);
	await expect(row).toContainText("Mining productivity at level 6");
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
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

test("uses an exported achievement directly without requesting the host thumbnail", async ({page}) => {
	await openDashboard(page, "exported");
	await page.getByText("Extended preview").click();
	await expect(page.getByText("Images available")).toBeVisible();
	await expect(page.locator(".cr-achievement img")).toHaveJSProperty("naturalWidth", 1);
	expect(await page.evaluate(() => window.previewRequests ?? 0)).toBe(0);
});

test("a missing catalog leaves a text-only achievement without a host request", async ({page}) => {
	await openDashboard(page, "artwork");
	await page.getByText("Extended preview").click();
	const card = page.locator(".cr-achievement");
	await expect(card).toContainText("Getting on track");
	await expect(card.locator("img")).toHaveCount(0);
});

test("the Factorio sample uses an exported iron plate and limits pasted prefixes by character", async ({page}) => {
	await openDashboard(page, "exported");
	const field = page.getByLabel("In-game prefix", {exact: true});
	const preview = page.getByLabel("Factorio preview");
	const plate = preview.locator('img[title=":iron_plate:"]');
	await expect(plate).toBeVisible();
	await expect.poll(() => plate.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
	await field.fill("[Discord🚀]extra");
	await expect(field).toHaveValue("[Discord🚀]");
	await expect(preview).toHaveText("[Discord🚀] Ada: Any spare iron plates?");
});

test("an item-only export shows a partial status alongside the iron plate", async ({page}) => {
	await openDashboard(page, "item-only");
	await expect(page.getByLabel("Factorio preview").locator("img")).toBeVisible();
	await page.getByRole("button", {name: "Some images missing"}).focus();
	await expect(page.getByRole("tooltip")).toContainText("Iron plate preview available");
});

test("inserting at the prefix limit preserves the suffix and handles padded pastes like the CLI", async ({page}) => {
	await openDashboard(page);
	const field = page.getByLabel("In-game prefix", {exact: true});
	await field.fill("  [Our  Chat] ");
	await expect(field).toHaveValue("[Our Chat]");
	await field.press("End");
	await field.press("ArrowLeft");
	await page.keyboard.insertText("!");
	await expect(field).toHaveValue("[Our Chat]");
	await field.fill("[discord]");
	await field.press("End");
	await field.press("ArrowLeft");
	await page.keyboard.insertText("🚀!");
	await expect(field).toHaveValue("[discord🚀]");
	await field.press("Backspace");
	await expect(field).toHaveValue("[discord]");
});

test("a repeated character at the end of a prefix paste is part of the insertion", async ({page}) => {
	await openDashboard(page);
	const field = page.getByLabel("In-game prefix", {exact: true});
	await field.fill("123456789");
	await field.press("End");
	await page.keyboard.insertText("X9");
	await expect(field).toHaveValue("123456789X");
	await field.press("Control+a");
	await page.keyboard.insertText("ABCDEFGHIJX");
	await expect(field).toHaveValue("ABCDEFGHIJ");
});

test("collapsing spaces on prefix replacement leaves the caret before the closing bracket", async ({page}) => {
	await openDashboard(page);
	const field = page.getByLabel("In-game prefix", {exact: true});
	await field.fill("[Our Chat]");
	await field.press("End");
	await field.press("ArrowLeft");
	await field.press("Control+Shift+ArrowLeft");
	await page.keyboard.insertText(" Team");
	await expect(field).toHaveValue("[Our Team]");
	await field.press("Backspace");
	await expect(field).toHaveValue("[Our Tea]");
});

test("committing an IME edit at the prefix limit preserves the original characters and caret", async ({page}) => {
	await openDashboard(page);
	const field = page.getByLabel("In-game prefix", {exact: true});
	await field.fill("[Our Chat]");
	await field.press("End");
	await field.press("ArrowLeft");
	const session = await page.context().newCDPSession(page);
	await session.send("Input.imeSetComposition", {text: "中文", selectionStart: 2, selectionEnd: 2});
	await session.send("Input.insertText", {text: "中文"});
	await session.detach();
	await expect(field).toHaveValue("[Our Chat]");
	await field.press("Backspace");
	await expect(field).toHaveValue("[Our Cha]");
});

test("a legacy prefix loses just one character on Backspace or Delete and can be discarded", async ({page}) => {
	await openDashboard(page, "legacy-prefix");
	const field = page.getByLabel("In-game prefix", {exact: true});
	for (const [position, key, expected] of [
		["End", "Backspace", "[Our Discord"],
		["Home", "Delete", "Our Discord]"],
	]) {
		await field.press(position);
		await field.press(key);
		await expect(field).toHaveValue(expected);
		await expect(page.getByRole("button", {name: "Apply"})).toBeDisabled();
		await page.getByRole("button", {name: "Revert"}).click();
		await expect(field).toHaveValue("[Our Discord]");
	}
	await field.fill("  [Our  Chat] ");
	await expect(field).toHaveValue("[Our Chat]");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("a legacy prefix can shrink in place without growing or saving an overlong draft", async ({page}) => {
	await openDashboard(page, "legacy-prefix");
	const field = page.getByLabel("In-game prefix", {exact: true});
	const save = page.getByRole("button", {name: "Apply"});
	await field.press("End");
	await field.press("ArrowLeft");
	for (const expected of ["[Our Discor]", "[Our Disco]"]) {
		await field.press("Backspace");
		await expect(field).toHaveValue(expected);
		await expect(save).toBeDisabled();
	}
	await page.keyboard.insertText("!");
	await expect(field).toHaveValue("[Our Disco]");
	await expect(save).toBeDisabled();
	await field.press("Backspace");
	await expect(field).toHaveValue("[Our Disc]");
	await expect(page.getByLabel("Factorio preview")).toContainText("[Our Disc] Ada");
	await save.click();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites?.["chat_relay.in_game_prefix"]))
		.toBe("[Our Disc]");
});

test("a legacy prefix shows its fallback until an operator confirms a reset", async ({page}) => {
	await openDashboard(page, "legacy-prefix");
	const field = page.getByLabel("In-game prefix", {exact: true});
	await expect(field).toHaveValue("[Our Discord]");
	await expect(page.getByRole("alert")).toContainText("Use at most 10 characters");
	await expect(page.getByLabel("Factorio preview")).toContainText("[discord] Ada");
	await page.getByRole("button", {name: "Reset in-game prefix"}).click();
	await expect(field).toHaveValue("[discord]");
	await page.getByRole("button", {name: "Apply"}).click();
	await expect(page.getByRole("dialog").getByRole("cell"))
		.toHaveText(['Invalid prefix (using "[discord]")', '"[discord]"']);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites?.["chat_relay.in_game_prefix"]))
		.toBe("[discord]");
});

test("previews the in-game prefix, reviews a clear and saves only on confirmation", async ({page}) => {
	await openDashboard(page);
	const field = page.getByLabel("In-game prefix", {exact: true});
	const preview = page.getByLabel("Factorio preview");
	const save = page.getByRole("button", {name: "Apply"});
	await expect(preview).toHaveText("[discord] Ada: Any spare iron plates?");
	await expect(preview.locator("img")).toHaveCount(0);
	await field.fill("[Discord]");
	await expect(preview).toHaveText("[Discord] Ada: Any spare iron plates?");
	const reset = page.getByRole("button", {name: "Reset in-game prefix"});
	await reset.hover();
	await expect(page.getByRole("tooltip")).toHaveText("Reset prefix to [discord]");
	await reset.click();
	await expect(field).toHaveValue("[discord]");
	await expect(save).toHaveCount(0);
	await field.fill("[gps=1,2]");
	await expect(page.getByRole("alert")).toContainText("plain text");
	await expect(save).toBeDisabled();
	await field.clear();
	await expect(preview).toHaveText("Ada: Any spare iron plates?");
	await expect(field).toHaveAccessibleDescription("No prefix. Reset restores [discord].");
	await save.click();
	const review = page.getByRole("dialog", {name: "Review 1 change"});
	await expect(review.getByRole("cell")).toHaveText(['"[discord]"', "No prefix"]);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await review.getByText("Confirm save").click();
	await expect(page.locator(".change-review")).toHaveCount(0);
	expect(await page.evaluate(() => window.controllerWrites)).toEqual({"chat_relay.in_game_prefix": ""});
	await field.fill("[Team]");
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(field).toHaveValue("");
});

test("clock selection updates every row and only edits the draft", async ({page}) => {
	await openDashboard(page);
	await page.getByText("Extended preview").click();
	const messages = page.locator(".cr-message");
	for (const [mode, prefix] of [["Discord", "3:05 AM - "], ["UTC", "08:05 - "], ["Off", "["]]) {
		await page.getByLabel("Timestamp format", {exact: true}).getByText(mode, {exact: true}).click();
		await expect(messages).toHaveCount(previewCount);
		expect((await messages.allTextContents()).every(line => line.startsWith(prefix))).toBe(true);
	}
	await expect(page.locator(".change-review")).toHaveCount(0);
});

test("bot actions and notification guidance are available on demand", async ({page}) => {
	await openDashboard(page);
	await page.locator("header").getByText("Manage bot").click();
	await expect(page.getByRole("menuitem")).toHaveCount(4);
	await expect(page.getByRole("menuitem", {name: "Item icons"})).toHaveCount(0);
	await page.getByText("Remove token").click();
	await page.getByText("Undo removal").click();
	await expect(page.locator(".change-review")).toHaveCount(0);
	await page.getByRole("button", {name: "About Autosaves"}).focus();
	await expect(page.getByRole("tooltip")).toContainText("filename");
});

const allMatches = tab => tab.getByRole("checkbox", {name: /Select all matching|Deselect all matching/}).first();

async function selectItems(tab) {
	await tab.getByRole("button", {name: "All", exact: true}).click();
	await tab.getByLabel("Filter icons").selectOption("item");
	await allMatches(tab).check();
}

async function openIcons(page, outage) {
	await openDashboard(page, outage);
	expect(await page.evaluate(() => window.packReads)).toBeUndefined();
	await page.getByRole("tab", {name: "Emojis"}).click();
	const dialog = page.getByRole("tabpanel", {name: "Emojis"});
	await expect(dialog.locator(".ir-pack")).toBeVisible();
	await dialog.getByRole("button", {name: "All", exact: true}).click();
	return dialog;
}

const syncAction = tab => tab.locator(".ir-actions .ir-primary");

async function chooseDestination(page, name) {
	await page.locator(".ir-title .ant-select-selector").click();
	const option = page.locator(".ant-select-item-option").filter({hasText: name});
	await expect(option.locator(".ant-avatar")).toBeVisible();
	await option.click();
}

test("bulk emoji labels count additions for the selected app or server", async ({page}) => {
	const tab = await openIcons(page);
	for (const type of ["app", "server"]) {
		if (type === "server") { await chooseDestination(page, "Solar"); }
		await expect(syncAction(tab)).toHaveCount(0);
		await tab.getByLabel("Iron plate", {exact: true}).check();
		await expect(syncAction(tab)).toHaveAccessibleName(`Add 1 ${type} emoji`);
		await tab.getByLabel("Processing unit", {exact: true}).check();
		await tab.getByLabel("Nauvis", {exact: true}).check();
		await expect(syncAction(tab)).toHaveAccessibleName(`Add 3 ${type} emojis`);
	}
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

test("destination changes keep searches and filters but clear selections and stale actions", async ({page}) => {
	const tab = await openIcons(page, "graphics");
	const query = tab.getByRole("searchbox");
	const filter = tab.getByLabel("Filter icons");
	await query.fill("iron");
	await filter.selectOption("item");
	await tab.getByLabel("Iron plate", {exact: true}).check();
	await page.evaluate(() => { window.holdInventory = true; });
	await chooseDestination(page, "Solar");
	await page.waitForFunction(() => Boolean(window.releaseInventory));
	await expect(filter).toHaveValue("item", {timeout: 1000});
	await expect(query).toHaveValue("iron");
	await expect(tab.getByText("app emoji slots in use")).toHaveCount(0);
	await expect(tab.getByRole("button", {name: /Add 1 (app|server) emoji/})).toHaveCount(0);
	await page.evaluate(() => { window.holdInventory = false; window.releaseInventory(); });
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await expect(filter).toHaveValue("item");
	await expect(query).toHaveValue("iron");
	await expect(tab.getByLabel("Iron plate", {exact: true})).not.toBeChecked();
	await filter.selectOption("other");
	await query.fill("wav");
	await chooseDestination(page, "Lunar");
	await expect(tab.locator(".ir-footer")).toContainText("Lunar");
	await expect(filter).toHaveValue("other");
	await expect(query).toHaveValue("wav");
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeVisible();
	await page.goBack();
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await expect(filter).toHaveValue("other");
	await expect(query).toHaveValue("wav");
	await filter.selectOption("item");
	await expect(query).toHaveValue("wav");
	expect(await page.evaluate(() => window.applied ?? window.removed)).toBeUndefined();
});

test("a first edit near the bottom stays visible above the pending changes bar", async ({page}) => {
	await page.setViewportSize({width: 320, height: 568});
	await openDashboard(page);
	const last = page.locator(".cr-dashboard button:enabled").last();
	await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
	await last.focus();
	await last.press("Space");
	const bar = page.getByRole("region", {name: "Unsaved changes"});
	await expect(bar).toBeInViewport({ratio: 1});
	await expect.poll(async () => {
		const focused = await last.boundingBox();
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

test("search for an unlinked emoji respects the selected type's localized name", async ({page}) => {
	const tab = await openIcons(page, "cross-category");
	await tab.getByRole("button", {name: "On Discord"}).click();
	await tab.getByRole("searchbox").fill("placed");
	const rename = tab.getByRole("button", {name: "Rename steel_chest"});
	await tab.getByLabel("Filter icons").selectOption("entity");
	await expect(rename).toBeVisible();
	await tab.getByLabel("Filter icons").selectOption("item");
	await expect(rename).toHaveCount(0, {timeout: 1200});
});

test("a shared row identifies the matching category and keeps one selection", async ({page}) => {
	const tab = await openIcons(page, "cross-category");
	await tab.getByRole("button", {name: "Available to add"}).click();
	await tab.getByRole("button", {name: "Shared", exact: true}).click();
	const filter = tab.getByLabel("Filter icons");
	await filter.selectOption("entity");
	await expect(tab.locator(".ir-list label")).toContainText("Entity", {timeout: 1500});
	await tab.getByRole("checkbox", {name: "Steel chest"}).check();
	await filter.selectOption("item");
	await expect(tab.getByRole("checkbox", {name: "Steel chest"})).toBeChecked();
	await expect(syncAction(tab)).toHaveText("Add 1 app emoji");
	await tab.getByRole("button", {name: "Shared image for Steel chest"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Item · steel-chest");
	await expect(dialog).toContainText("Entity · steel-chest");
	await dialog.getByRole("button", {name: "Close"}).click();
	await syncAction(tab).click();
	await expect.poll(() => page.evaluate(() => window.review)).toEqual([
		{category: "item", id: "steel-chest"}, {category: "entity", id: "steel-chest"},
	]);
});

test("each catalog type submits a distinct reference", async ({page}) => {
	const tab = await openIcons(page, "categories");
	await tab.getByRole("button", {name: "Available to add"}).click();
	const types = [["Entities", "Small biter"], ["Virtual signals", "Signal A"], ["Fluids", "Crude oil"]];
	for (const [label, name] of types) {
		await tab.getByLabel("Filter icons").selectOption({label}, {timeout: 2000});
		await expect(tab.locator(".ir-list label")).toHaveCount(1);
		await tab.getByRole("checkbox", {name, exact: true}).check();
	}
	await expect(syncAction(tab)).toHaveText("Add 3 app emojis");
	await syncAction(tab).click();
	await expect.poll(() => page.evaluate(() => window.review)).toEqual([
		{category: "fluid", id: "crude-oil"}, {category: "virtual-signal", id: "signal-A"},
		{category: "entity", id: "small-biter"},
	]);
});

test("empty categories do not imply that Discord has no editable emojis", async ({page}) => {
	const tab = await openIcons(page, "categories");
	await tab.getByRole("button", {name: "On Discord"}).click();
	await tab.getByLabel("Filter icons").selectOption("entity");
	await expect(tab.getByText("No matching emojis.")).toBeVisible({timeout: 1500});
	await expect(allMatches(tab)).toHaveCount(0);
	await tab.getByLabel("Filter icons").selectOption("other");
	await expect(tab.getByRole("button", {name: "Rename wink"})).toBeVisible();
});

test("an unlinked planet stays distinct from the pack entry and unrelated emojis", async ({page}) => {
	const tab = await openIcons(page, "categories");
	await tab.getByRole("button", {name: "On Discord"}).click();
	await expect(tab).not.toContainText("Non-Factorio emoji", {timeout: 1200});
	await tab.getByLabel("Filter icons").selectOption("space-location");
	await expect(tab.getByRole("button", {name: "Rename nauvis"})).toBeVisible();
	await expect(tab.getByRole("button", {name: "Remove wink"})).toHaveCount(0);
	await expect(tab).toContainText("Unlinked");
	await expect(tab.getByRole("button", {name: "Remove emoji for Nauvis"})).toHaveCount(0);
	await tab.getByRole("button", {name: "Available to add"}).click();
	await expect(tab.getByRole("button", {name: "Add emoji for Nauvis"})).toBeVisible();
	expect(await page.evaluate(() => window.applied ?? window.renamed ?? window.removed)).toBeUndefined();
});

test("grouped images keep their aliases and filters across destinations", async ({page}) => {
	const tab = await openIcons(page, "shared-art");
	await tab.getByRole("button", {name: "Available to add"}).click();
	await tab.getByLabel("Filter icons").selectOption("item");
	const shared = tab.getByRole("button", {name: "Shared", exact: true});
	await shared.click();
	await tab.getByRole("searchbox").fill(":steam_engine:");
	await expect(tab.locator(".ir-list label")).toHaveCount(1);
	await expect(tab.locator(".ir-list")).toContainText("Changed");
	await tab.getByRole("button", {name: /Shared image for/}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Steam engine");
	await expect(dialog).toContainText("Burner generator");
	await dialog.getByRole("button", {name: "Close"}).press("Escape");
	await expect(dialog).toBeHidden();
	await allMatches(tab).check();
	await expect(syncAction(tab)).toHaveText("Add 1 app emoji");
	await chooseDestination(page, "Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await expect(tab.getByRole("searchbox")).toHaveValue(":steam_engine:");
	await expect(tab.getByLabel("Filter icons")).toHaveValue("item");
	await expect(shared).toHaveAttribute("aria-pressed", "true");
	await expect(tab.getByRole("button", {name: "Available to add"})).toHaveAttribute("aria-pressed", "true");
	await expect(allMatches(tab)).not.toBeChecked();
	await allMatches(tab).check();
	await expect(tab).toContainText("31 slots free after adding");
	await syncAction(tab).click();
	await expect.poll(() => page.evaluate(() => window.review?.map(row => row.id)))
		.toEqual(["steam-engine", "burner-generator"]);
});

test("capacity guidance follows the selected images and clears at the limit", async ({page}) => {
	const tab = await openIcons(page, "graphics");
	await chooseDestination(page, "Solar");
	await tab.getByRole("button", {name: "Available to add"}).click();
	await tab.getByLabel("Iron plate", {exact: true}).check();
	await expect(tab.getByRole("alert")).toHaveCount(0);
	await allMatches(tab).check();
	await expect(tab.getByRole("alert")).toContainText("Selection needs 123 slots. 32 available.");
	await expect(syncAction(tab)).toBeDisabled();
	await tab.getByRole("button", {name: "Clear selection"}).click();
	await expect(tab.getByRole("alert")).toHaveCount(0);
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

test("search stays narrow across types and hidden unlinked selections can be inspected", async ({page}) => {
	const tab = await openIcons(page, "synced");
	const query = tab.getByRole("searchbox");
	const filter = tab.getByLabel("Filter icons");
	await query.fill(":wink:");
	await filter.selectOption("other");
	await expect(query).toHaveValue(":wink:");
	await allMatches(tab).check();
	await expect(tab.getByRole("button", {name: "Remove 1 app emoji"})).toBeEnabled();
	await filter.selectOption("item");
	await filter.selectOption("other");
	await query.fill("wav");
	await tab.getByRole("button", {name: /1 selected.*1 hidden/}).click();
	await expect(tab.getByRole("checkbox", {name: "wink"})).toBeChecked();
	await expect(tab.getByRole("checkbox", {name: "waving"})).toHaveCount(0);
	await tab.getByRole("button", {name: "Back to list"}).click();
	await expect(query).toHaveValue("wav");
	expect(await page.evaluate(() => window.removed)).toBeUndefined();
});

test("other emojis share the filter and keep the catalog selection separate", async ({page}) => {
	const tab = await openIcons(page, "graphics");
	await tab.getByLabel("Iron plate", {exact: true}).check();
	const filter = tab.getByLabel("Filter icons");
	await expect(filter.locator("option")).toContainText([/Unlinked Discord emojis/]);
	await filter.selectOption("other");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeVisible();
	await tab.getByRole("searchbox").fill("wink");
	await expect(tab.getByRole("button", {name: "Rename waving"})).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Rename wink"})).toBeVisible();
	await allMatches(tab).check();
	await expect(tab.getByRole("button", {name: "Remove 1 app emoji"})).toBeEnabled();
	await filter.selectOption("all");
	await tab.getByRole("searchbox").clear();
	await expect(tab.getByLabel("Iron plate", {exact: true})).toBeChecked();
	expect(await page.evaluate(() => window.applied ?? window.renamed)).toBeUndefined();
});

test("server messages use the destination name and rows show Discord shortcodes", async ({page}) => {
	const tab = await openIcons(page);
	await chooseDestination(page, "Solar");
	await expect(tab.getByText("server emoji slots in use")).toBeVisible();
	await tab.getByLabel("Iron plate", {exact: true}).check();
	await syncAction(tab).click();
	await expect(tab.getByRole("status")).toContainText("Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await expect(tab).not.toContainText(/100000000000000001|\bsynced\b/i);
	await expect(tab.locator(".ir-list")).toContainText(":iron_plate:");
});

test("Add emoji applies only that row and existing shortcodes can be checked and unchecked", async ({page}) => {
	const tab = await openIcons(page, "badged");
	const existing = tab.getByLabel("Iron plate", {exact: true});
	await existing.check();
	await expect(syncAction(tab)).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Remove 1 app emoji"})).toBeVisible();
	await existing.uncheck();
	expect(await page.evaluate(() => window.applied ?? window.review)).toBeUndefined();
	await existing.check();
	await tab.getByRole("button", {name: "Add emoji for Nauvis", exact: true}).click();
	await expect(tab.getByText(":nauvis:", {exact: true})).toBeVisible();
	await expect(tab.getByRole("status")).toContainText("FactoBot");
	expect(await page.evaluate(() => window.review)).toEqual([{category: "space-location", id: "nauvis"}]);
	await tab.getByRole("searchbox").fill(":iron_plate:");
	await expect(tab.locator(".ir-list code")).toHaveCount(1);
	await existing.check();
	await existing.uncheck();
	await expect(tab.getByText(":iron_plate:", {exact: true})).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites ?? window.renamed)).toBeUndefined();
});

test("a single add leaves unrelated selections intact until a manual refresh", async ({page}) => {
	const tab = await openIcons(page);
	await tab.getByRole("checkbox", {name: "Nauvis", exact: true}).check();
	await tab.getByRole("button", {name: "Add emoji for Iron plate"}).click();
	await expect(tab.getByText(":iron_plate:")).toBeVisible();
	await expect(tab.getByRole("checkbox", {name: "Nauvis", exact: true})).toBeChecked();
	await expect(tab.getByLabel("Iron plate", {exact: true})).not.toBeChecked();
	await expect(syncAction(tab)).toHaveText("Add 1 app emoji");
	await tab.getByRole("button", {name: "Refresh"}).click();
	await expect(tab.getByRole("checkbox", {name: "Nauvis", exact: true})).not.toBeChecked();
	expect(await page.evaluate(() => window.review)).toEqual([{category: "item", id: "iron-plate"}]);
});

test("a lost add reply preserves unrelated selections after verification without another upload", async ({page}) => {
	const tab = await openIcons(page, "lost-add-reply");
	await tab.getByRole("checkbox", {name: "Nauvis"}).check();
	await tab.getByRole("button", {name: "Add emoji for Iron plate"}).click();
	await expect(tab.getByText(":iron_plate:")).toBeVisible();
	await expect(tab.getByRole("checkbox", {name: "Nauvis"})).toBeChecked();
	await expect(syncAction(tab)).toHaveText("Add 1 app emoji");
	expect(await page.evaluate(() => window.addAttempts)).toBe(1);
});

test("same-name servers are distinguishable before a direct add", async ({page}) => {
	await page.setViewportSize({width: 390, height: 900});
	const tab = await openIcons(page, "same-name");
	await page.locator(".ir-title .ant-select-selector").click();
	const choices = page.locator(".ant-select-item-option").filter({hasText: "Solar"});
	await expect(choices).toHaveCount(2);
	await expect(choices).toContainText(["100000000000000001", "200000000000000001"]);
	await choices.nth(1).click();
	await expect(tab.locator(".ir-title")).toContainText("200000000000000001");
	await expect(tab.locator(".ir-footer")).toHaveText(/Solar/);
	await tab.getByRole("button", {name: "Add emoji for Iron plate"}).click();
	await expect(tab.getByText(":iron_plate:")).toBeVisible();
	expect(await page.evaluate(() => window.destination)).toBe("200000000000000001");
	expect(await tab.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("destination heading and breadcrumbs navigate without discarding a draft", async ({page}) => {
	await openDashboard(page, "graphics");
	const prefix = page.getByRole("textbox", {name: "In-game prefix"});
	await prefix.fill("[Team]");
	await page.getByRole("tab", {name: "Emojis"}).click();
	const tab = page.getByRole("tabpanel", {name: "Emojis"});
	const nav = page.getByRole("navigation");
	await expect(nav).toHaveText(/Chat Relay.*Emojis.*FactoBot/);
	await expect(tab.getByRole("heading").locator(".ant-avatar")).toBeVisible();
	await expect(tab.getByRole("link", {name: "Space Age 2.0"})).toHaveAttribute("href", "/mods/mod-packs/7/view");
	await chooseDestination(page, "Solar");
	await expect(nav).toHaveText(/Chat Relay.*Emojis.*Solar/);
	await expect(page).toHaveURL(/server=100000000000000001/);
	await page.goBack();
	await expect(nav).toHaveText(/Chat Relay.*Emojis.*FactoBot/);
	await page.goForward();
	await expect(tab.getByText("server emoji slots in use")).toBeVisible();
	await nav.getByRole("link", {name: "Emojis"}).click();
	await expect(tab.getByText("app emoji slots in use")).toBeVisible();
	await nav.getByRole("link", {name: "Chat Relay"}).click();
	await expect(prefix).toHaveValue("[Team]");
	expect(await page.evaluate(() => window.controllerWrites ?? window.applied)).toBeUndefined();
});

test("base icons sync directly and only confirmed entries show Discord names", async ({page}) => {
	const tab = await openIcons(page, "badged");
	await expect(tab.getByLabel("Item quality")).toHaveCount(0);
	await expect(tab.getByText("Review selection")).toHaveCount(0);
	await expect(tab.getByText("New", {exact: true})).toHaveCount(0);
	await expect(tab.locator(".ir-list code")).toHaveCount(2);
	await tab.getByRole("checkbox", {name: "Nauvis", exact: true}).check();
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
	await syncAction(tab).click();
	await expect(tab.locator(".ir-list code")).toHaveCount(3);
	expect(await page.evaluate(() => window.review)).toEqual([{id: "nauvis", category: "space-location"}]);
	await expect(tab.getByRole("checkbox", {name: "Nauvis", exact: true})).toBeEnabled();
});

for (const outage of ["changed-bot", "missing-status", "changed-server"]) {
	test(`stale destination blocks sync until verified again - ${outage}`, async ({page}) => {
		const tab = await openIcons(page, outage);
		if (outage === "changed-server") { await chooseDestination(page, "Solar"); }
		await expect(tab.getByRole("alert")).toContainText("verify the destination");
		await expect(syncAction(tab)).toHaveCount(0);
		expect(await page.evaluate(() => window.applied ?? window.review)).toBeUndefined();
		await tab.getByRole("button", {name: "Refresh"}).click();
		if (outage === "missing-status") {
			await expect(tab.getByRole("alert")).toContainText("verify the destination");
			return;
		}
		await tab.getByRole("button", {name: "All", exact: true}).click();
		await tab.getByRole("checkbox", {name: "Nauvis", exact: true}).check();
		const name = outage === "changed-bot" ? "ReplacementBot" : "Solar Two";
		await expect(syncAction(tab)).toHaveAttribute("title", `Add to ${name}`);
		await expect(syncAction(tab)).toHaveText(outage === "changed-bot" ? "Add 1 app emoji" : "Add 1 server emoji");
		await syncAction(tab).click();
		await expect(tab.getByText(/Created 1 emoji/)).toBeVisible();
	});
}

test("keep the search in view after sync to show the resulting status", async ({page}) => {
	const tab = await openIcons(page, "graphics");
	await tab.getByRole("searchbox").fill("sample-102");
	await allMatches(tab).check();
	await syncAction(tab).click();
	await expect(tab.getByText(/Created 1 emoji/)).toBeVisible();
	await expect(tab.getByRole("searchbox")).toHaveValue("sample-102");
	await expect(tab.locator(".ir-list label")).toHaveCount(1);
	await expect(tab.locator(".ir-list")).toContainText(":sample_102:");
});

test("bot and server artwork appears in the heading and menu when Discord supplies images", async ({page}) => {
	await openDashboard(page, "avatars");
	await page.route("https://cdn.discordapp.com/**", route => route.fulfill({
		body: Buffer.from(png, "base64"), contentType: "image/png",
	}));
	await page.getByRole("tab", {name: "Emojis"}).click();
	const title = page.locator(".ir-title");
	await expect(title.locator("img")).toHaveAttribute("src", /avatars\/100000000000000001\/avatar/);
	await chooseDestination(page, "Lunar");
	await expect(title.locator("img")).toHaveAttribute("src", /icons\/200000000000000001\/moon/);
	await expect(page.getByRole("navigation")).toContainText("Lunar");
	await page.reload();
	await expect(page.getByRole("navigation")).toContainText("Lunar");
	await expect(page.getByText("server emoji slots in use")).toBeVisible();
});

test("one click sync checks the current pack and destination first", async ({page}) => {
	const tab = await openIcons(page, "multiple-packs");
	await tab.getByLabel("Artwork source").selectOption("12");
	await selectItems(tab);
	await expect(syncAction(tab)).toHaveText("Add 2 app emojis");
	await syncAction(tab).click();
	await expect(tab.getByText(/Created 2 emojis/)).toBeVisible();
	expect(await page.evaluate(() => [window.applied, window.iconPack, window.review])).toEqual([
		"review", 12, [{category: "item", id: "iron-plate"}, {category: "item", id: "processing-unit"}],
	]);
	await expect(tab.locator(".ir-list code")).toHaveCount(2);
});

test("remove one app emoji only after confirmation and refresh the remaining slots", async ({page}) => {
	const tab = await openIcons(page, "synced");
	const remove = tab.getByRole("button", {name: "Remove emoji for Iron plate"});
	await expect(remove).toBeVisible({timeout: 2000});
	await remove.click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText(":iron_plate:");
	await expect(dialog).toContainText("FactoBot");
	await expect(dialog).toContainText("3 entries across 2 mod packs");
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
	await tab.getByRole("searchbox").fill("iron");
	await remove.click();
	await dialog.getByRole("button", {name: "Remove emoji"}).click();
	await expect(tab.getByRole("button", {name: "Add emoji for Iron plate"})).toBeVisible();
	await expect(tab.getByRole("searchbox")).toHaveValue("iron");
	await expect(tab.locator(".ir-stats")).toContainText("1,997");
	await tab.getByRole("searchbox").fill("");
	await expect(tab.getByText(":processing_unit:")).toBeVisible();
	expect(await page.evaluate(() => window.removedIcons)).toEqual([
		expect.objectContaining({oldName: "iron_plate", ref: {id: "iron-plate", category: "item"}}),
	]);
	await chooseDestination(page, "Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await expect(tab.getByRole("button", {name: /Remove emoji for/})).toHaveCount(2);
});

test("changed and unused entries can free the slot of their old emoji", async ({page}) => {
	const tab = await openIcons(page, "old-artwork");
	await tab.getByRole("button", {name: "On Discord"}).click();
	await expect(tab.getByRole("button", {name: /Remove emoji for/})).toHaveCount(3);
	await expect(tab.getByRole("button", {name: "Add emoji for Copper plate"})).toBeVisible();
	await allMatches(tab).check();
	await tab.getByRole("button", {name: "Remove 2 app emojis"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText(":copper_plate:");
	await expect(dialog).toContainText(":removed:");
	await dialog.getByRole("button", {name: "Remove 2 emojis"}).click();
	await expect(tab).toContainText("Removed 2 of 2 emojis");
	expect(await page.evaluate(() => window.removedIcons.map(entry => entry.oldName)))
		.toEqual(["copper_plate", "removed"]);
	await tab.getByRole("button", {name: "All", exact: true}).click();
	await expect(tab.getByRole("button", {name: "Add emoji for Wire"})).toBeVisible();
	await expect(tab.getByRole("button", {name: /Remove emoji for/})).toHaveCount(0);
	await expect(tab.getByRole("checkbox", {checked: true})).toHaveCount(0);
});

test("removing an old emoji names its own entry and the entries still using it", async ({page}) => {
	const tab = await openIcons(page, "old-shared-artwork");
	await tab.getByRole("searchbox").fill("copper plate");
	await tab.getByRole("button", {name: "Remove emoji for Copper plate"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText(":copper_plate:");
	await expect(dialog).toContainText("Also used by Copper cable");
	await dialog.getByRole("button", {name: "Cancel"}).click();
	// Wire has the same new image but holds a different emoji. Lamp has the image and no emoji.
	await tab.getByRole("searchbox").fill("wire");
	await tab.getByRole("button", {name: "Remove emoji for Wire"}).click();
	await expect(dialog).toContainText(":wire:");
	await expect(dialog).not.toContainText("Also used by");
	await dialog.getByRole("button", {name: "Cancel"}).click();
	await tab.getByRole("searchbox").fill("lamp");
	await expect(tab.getByRole("button", {name: "Add emoji for Lamp"})).toBeVisible();
	await expect(tab.getByRole("button", {name: /Remove emoji for/})).toHaveCount(0);
	await tab.getByRole("searchbox").fill("");
	for (const name of ["Copper plate", "Wire", "Lamp"]) { await tab.getByLabel(name, {exact: true}).check(); }
	await expect(tab).toContainText("1,997 slots free after adding");
	await expect(syncAction(tab)).toHaveText("Add 1 app emoji");
	await tab.getByRole("button", {name: "Clear selection"}).click();
	await tab.getByRole("button", {name: "Add emoji for Lamp"}).click();
	await expect.poll(() => page.evaluate(() => window.review?.map(row => row.id).sort()))
		.toEqual(["copper-plate", "lamp", "wire"]);
});

for (const type of ["app", "server"]) {
	test(`bulk removal confirms only selected ${type} slots and keeps additions`, async ({page}) => {
		await page.setViewportSize({width: type === "app" ? 1040 : 390, height: 850});
		const tab = await openIcons(page, "synced");
		if (type === "server") {
			await chooseDestination(page, "Solar");
			await expect(tab.locator(".ir-footer")).toContainText("Solar");
		}
		await tab.getByRole("button", {name: "On Discord"}).click();
		await allMatches(tab).check();
		await tab.getByRole("button", {name: "All", exact: true}).click();
		await tab.getByLabel("Nauvis", {exact: true}).check();
		await expect(syncAction(tab)).toHaveText(`Add 1 ${type} emoji`);
		const action = tab.getByRole("button", {name: `Remove 2 ${type} emojis`});
		await expect(action).toBeVisible({timeout: 1500});
		await action.click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText(type === "server" ? "Solar" : "FactoBot");
		await expect(dialog).toContainText(`2 ${type} emoji slots`);
		await expect(dialog).toContainText(":iron_plate:");
		await expect(dialog).toContainText(":processing_unit:");
		await expect(dialog.getByRole("button", {name: "Cancel"})).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
		await action.click();
		await dialog.getByRole("button", {name: "Remove 2 emojis"}).click();
		await expect(tab.getByText("1 selected", {exact: true})).toBeVisible();
		await expect(tab.getByLabel("Nauvis", {exact: true})).toBeChecked();
		expect(await page.evaluate(() => window.removedIcons.map(r => r.serverId ?? "app")))
			.toEqual(Array(2).fill(type === "server" ? "100000000000000001" : "app"));
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
		expect(await tab.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	});
}

test("bulk add keeps existing emojis selected without deleting them", async ({page}) => {
	const tab = await openIcons(page, "synced");
	await allMatches(tab).check();
	await tab.getByRole("button", {name: "Add 1 app emoji"}).click();
	await expect(tab.getByText(":nauvis:")).toBeVisible();
	await expect(tab.getByRole("button", {name: "Remove 2 app emojis"})).toBeVisible({timeout: 1500});
	await expect(tab.getByLabel("Nauvis", {exact: true})).not.toBeChecked();
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
});

test("two aliases share one row and remove one slot and keep other icons", async ({page}) => {
	const tab = await openIcons(page, "aliases");
	await tab.getByRole("searchbox").fill("plate");
	await allMatches(tab).check();
	await expect(tab.getByText("1 selected", {exact: true})).toBeVisible();
	await tab.getByRole("button", {name: "Remove 1 app emoji"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog.locator("li")).toHaveCount(1);
	await expect(dialog).toContainText("3 entries across 2 mod packs");
	await dialog.getByRole("button", {name: "Remove emoji"}).click();
	await expect(tab.getByRole("button", {name: "Clear selection"})).toHaveCount(0);
	expect(await page.evaluate(() => window.removedIcons)).toHaveLength(1);
});

for (const mode of ["lost-app-remove", "slow-app-remove"]) {
	test(`bulk removal stops after the first request on ${mode}`, async ({page}) => {
		const tab = await openIcons(page, mode);
		await tab.getByRole("button", {name: "On Discord"}).click();
		await allMatches(tab).check();
		await tab.getByRole("button", {name: "Remove 2 app emojis"}).click();
		const dialog = page.getByRole("dialog");
		await dialog.getByRole("button", {name: "Remove 2 emojis"}).click();
		if (mode === "slow-app-remove") {
			await dialog.getByRole("button", {name: "Stop after current emoji"}).click();
			await page.evaluate(() => window.finishAppRemove());
			await expect(tab).toContainText("Stopped. Removed 1 of 2");
		} else {
			await expect(tab).toContainText("Couldn’t confirm removal");
		}
		await expect(tab.getByText(":processing_unit:")).toBeVisible();
		expect(await page.evaluate(() => window.removedIcons)).toHaveLength(1);
	});
}

test("server removal requires separate permission even for app managers", async ({page}) => {
	const tab = await openIcons(page, "no-server-remove");
	await expect(tab.getByRole("button", {name: "Remove emoji for Iron plate"})).toBeVisible();
	await chooseDestination(page, "Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await allMatches(tab).check();
	await expect(tab.getByRole("button", {name: /Remove emoji for|Remove \d+ server/})).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Remove wink"})).toBeVisible();
	await expect(syncAction(tab)).toHaveText("Add 1 server emoji");
});

test("other server emojis have separate filtered selections and count only standard slots", async ({page}) => {
	const tab = await openIcons(page, "synced");
	await chooseDestination(page, "Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await tab.getByLabel("Iron plate", {exact: true}).check();
	await tab.getByLabel("Filter icons").selectOption("other");
	await tab.getByRole("searchbox").fill("wink");
	await allMatches(tab).check();
	await tab.getByRole("searchbox").clear();
	await tab.getByRole("checkbox", {name: "waving"}).check();
	await tab.getByRole("button", {name: "Remove 2 server emojis"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("1 server emoji slot");
	await expect(dialog).not.toContainText(":iron_plate:");
	expect(await page.evaluate(() => window.removed)).toBeUndefined();
	await dialog.getByRole("button", {name: "Remove 2 emojis"}).click();
	await expect(tab.getByText("No editable emojis outside Chat Relay.")).toBeVisible();
	expect(await page.evaluate(() => window.removed.map(r => r.oldName))).toEqual(["waving", "wink"]);
	expect(await page.evaluate(() => window.removedIcons)).toBeUndefined();
});

test("leaving a bulk external removal stops the batch and refreshes the original slot count", async ({page}) => {
	const tab = await openIcons(page, "slow-other-remove");
	await tab.getByLabel("Filter icons").selectOption("other");
	await allMatches(tab).check();
	await tab.getByRole("button", {name: "Remove 2 app emojis"}).click();
	await page.getByRole("dialog").getByRole("button", {name: "Remove 2 emojis"}).click();
	await page.waitForFunction(() => Boolean(window.finishOtherRemove));
	await page.goBack();
	await expect(page.getByRole("tab", {name: "Settings"})).toHaveAttribute("aria-selected", "true");
	await page.evaluate(() => window.finishOtherRemove());
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(tab.locator(".ir-stats")).toContainText("1,999", {timeout: 1500});
	expect(await page.evaluate(() => window.removed)).toHaveLength(1);
});

test("a lost app removal reply refreshes the inventory without repeating the delete", async ({page}) => {
	await page.setViewportSize({width: 390, height: 844});
	const tab = await openIcons(page, "lost-app-remove");
	await tab.getByRole("checkbox", {name: "Nauvis", exact: true}).check();
	await tab.getByRole("button", {name: "Remove emoji for Iron plate"}).click();
	await expect(page.getByRole("dialog")).toContainText("Older messages");
	await expect(page.getByRole("dialog").getByRole("button", {name: "Cancel"})).toBeFocused();
	await page.getByRole("dialog").getByRole("button", {name: "Remove emoji"}).click();
	await expect(tab).toContainText("Couldn’t confirm removal");
	await expect(tab.getByRole("button", {name: "Add emoji for Iron plate"})).toBeVisible();
	await expect(tab.getByRole("checkbox", {name: "Nauvis", exact: true})).toBeChecked();
	expect(await page.evaluate(() => window.removedIcons)).toHaveLength(1);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("a delayed app removal refreshes the inventory while Settings is open", async ({page}) => {
	const tab = await openIcons(page, "slow-app-remove");
	await tab.getByRole("button", {name: "Remove emoji for Iron plate"}).click();
	await page.getByRole("dialog").getByRole("button", {name: "Remove emoji"}).click();
	await page.waitForFunction(() => Boolean(window.finishAppRemove));
	await page.goBack();
	await expect(page.getByRole("tab", {name: "Settings"})).toHaveAttribute("aria-selected", "true");
	await page.evaluate(() => window.finishAppRemove());
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(tab.getByRole("button", {name: "Add emoji for Iron plate"})).toBeVisible({timeout: 1500});
	await expect(tab.locator(".ir-stats")).toContainText("1,997");
	expect(await page.evaluate(() => window.removedIcons)).toHaveLength(1);
});

test("app removal requires its own permission", async ({page}) => {
	const tab = await openIcons(page, "no-app-remove");
	await expect(tab.getByText(":iron_plate:")).toBeVisible();
	await expect(tab.getByRole("button", {name: /Remove emoji for/})).toHaveCount(0);
	await tab.getByLabel("Filter icons").selectOption("other");
	await expect(tab.getByRole("button", {name: "Remove waving"})).toBeVisible();
});

test("other emojis are editable without an export and a rename requires an explicit action", async ({page}) => {
	await openDashboard(page, "no-packs");
	await page.getByRole("tab", {name: "Emojis"}).click();
	const tab = page.getByRole("tabpanel", {name: "Emojis"});
	await tab.getByLabel("Filter icons").selectOption("other");
	await expect(tab).toContainText("FactoBot");
	await tab.getByRole("button", {name: "Rename waving"}).click();
	const name = tab.getByRole("textbox", {name: "Emoji name"});
	await name.press("Home");
	await name.press("ArrowRight");
	await name.press("X");
	await expect(name).toHaveValue("wXaving");
	await name.press("Escape");
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeVisible();
	await tab.getByRole("button", {name: "Rename waving"}).click();
	const save = tab.getByRole("button", {name: "Save name"});
	for (const value of ["", "a", "bad name", "a".repeat(33), "WINK", "item_0123abcd"]) {
		await name.fill(value);
		await expect(save).toBeDisabled();
	}
	await name.fill("a".repeat(32));
	await expect(save).toBeEnabled();
	await name.press("Control+a");
	await page.keyboard.insertText("wave_back");
	await expect(name).toHaveValue("wave_back");
	expect(await page.evaluate(() => window.renamed)).toBeUndefined();
	await save.click();
	await expect(tab.getByRole("button", {name: "Rename wave_back"})).toBeVisible();
	await expect(tab.getByRole("region", {name: "Unlinked Discord emojis"}))
		.toContainText("Renamed :waving: to :wave_back:");
	expect(await page.evaluate(() => window.renamed)).toEqual([{oldName: "waving", name: "wave_back"}]);
	expect(await page.evaluate(() => window.applied ?? window.controllerWrites)).toBeUndefined();
});

test("a late rename reply leaves the other destination’s search intact", async ({page}) => {
	const tab = await openIcons(page, "delayed-rename");
	await tab.getByLabel("Filter icons").selectOption("other");
	const query = tab.getByRole("searchbox");
	await query.fill("wav");
	await chooseDestination(page, "Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await tab.getByRole("button", {name: "Rename waving"}).click();
	await tab.getByLabel("Emoji name").fill("hello");
	await tab.getByText("Save name").click();
	await page.waitForFunction(() => Boolean(window.finishRename));
	await page.goBack();
	await expect(tab.locator(".ir-footer")).toContainText("FactoBot");
	await expect(query).toHaveValue("wav");
	await page.evaluate(() => window.finishRename());
	await expect(query).toBeEnabled();
	await expect(query).toHaveValue("wav", {timeout: 1000});
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeEnabled();
	expect(await page.evaluate(() => window.renamed)).toEqual([
		{serverId: "100000000000000001", oldName: "waving", name: "hello"},
	]);
});

test("other emojis use the selected server and recover from a failed rename without replaying it", async ({page}) => {
	await page.setViewportSize({width: 390, height: 900});
	const tab = await openIcons(page, "rename-failure");
	await chooseDestination(page, "Solar");
	await expect(tab.locator(".ir-footer")).toContainText("Solar");
	await tab.getByLabel("Filter icons").selectOption("other");
	await expect(tab).toContainText("Solar");
	await tab.getByRole("button", {name: "Rename waving"}).click();
	await tab.getByLabel("Emoji name").fill("hello");
	await tab.getByText("Save name").click();
	await expect(tab.getByRole("alert")).toBeVisible();
	await tab.getByRole("button", {name: "Refresh"}).click();
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeVisible();
	expect(await page.evaluate(() => window.renamed)).toEqual([
		{serverId: "100000000000000001", oldName: "waving", name: "hello"},
	]);
	expect(await tab.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("removing an emoji requires its own permission even when renaming is allowed", async ({page}) => {
	const tab = await openIcons(page, "no-remove");
	await tab.getByLabel("Filter icons").selectOption("other");
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeVisible();
	await expect(tab.getByRole("button", {name: /Remove/})).toHaveCount(0);
	expect(await page.evaluate(() => window.removed)).toBeUndefined();
});

test("removing an emoji drops the confirmation when removal permission changes", async ({page}) => {
	const tab = await openIcons(page, "remove-revoked");
	await tab.getByLabel("Filter icons").selectOption("other");
	const remove = tab.getByRole("button", {name: "Remove waving"});
	const dialog = page.getByRole("dialog");
	await remove.click();
	await expect(dialog).toBeVisible();
	const access = enabled => page.evaluate(detail => {
		window.dispatchEvent(new CustomEvent("remove-access", {detail}));
	}, enabled);
	await access(false);
	await expect(dialog).toHaveCount(0);
	await expect(remove).toHaveCount(0);
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeEnabled();
	await expect(tab.getByRole("searchbox")).toBeEnabled();
	await access(true);
	await expect(remove).toBeEnabled();
	await expect(dialog).toHaveCount(0);
	expect(await page.evaluate(() => window.removed)).toBeUndefined();
});

test("removing an app emoji requires explicit confirmation and rereads the current slot count", async ({page}) => {
	const tab = await openIcons(page);
	const filter = tab.getByLabel("Filter icons");
	await filter.selectOption("other");
	await expect(tab.getByRole("button", {name: "Rename waving"})).toBeVisible();
	await expect(tab.getByRole("button", {name: /^Remove /})).toHaveCount(2);
	await expect(tab.getByRole("checkbox")).toHaveCount(3);
	await expect(tab.locator(".ir-stats")).toContainText("1,998");
	const remove = tab.getByRole("button", {name: "Remove waving"});
	const dialog = page.getByRole("dialog");
	await remove.press("Enter");
	await expect(dialog).toContainText(":waving:");
	await expect(dialog).toContainText("FactoBot");
	await expect(dialog).toContainText(/permanently/i);
	await expect(dialog).toContainText(/older messages/i);
	await expect(dialog.getByRole("button", {name: "Cancel"})).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(remove).toBeFocused();
	await remove.click();
	await dialog.getByRole("button", {name: "Cancel"}).click();
	await expect(dialog).toHaveCount(0);
	expect(await page.evaluate(() => window.removed)).toBeUndefined();
	await remove.click();
	await dialog.getByRole("button", {name: "Remove emoji"}).click();
	await expect(tab.locator(".ir-stats")).toContainText("1,999");
	await expect(filter).toHaveValue("other");
	await expect(tab.getByRole("button", {name: "Rename wink"})).toBeVisible();
	await expect(remove).toHaveCount(0);
	expect(await page.evaluate(() => window.removed)).toEqual([
		{applicationId: "100000000000000001", id: "300000000000000001", oldName: "waving"},
	]);
	expect(await page.evaluate(() => window.renamed ?? window.applied ?? window.controllerWrites)).toBeUndefined();
});

test("removing a server emoji recovers a lost reply with Refresh and never replays it", async ({page}) => {
	await page.setViewportSize({width: 390, height: 900});
	const tab = await openIcons(page, "lost-remove-reply");
	await chooseDestination(page, "Lunar");
	await expect(tab.locator(".ir-footer")).toContainText("Lunar");
	await tab.getByLabel("Filter icons").selectOption("other");
	await tab.getByRole("button", {name: "Remove wink"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Lunar");
	await expect(dialog).toContainText(":wink:");
	await expect(dialog).toContainText("200000000000000001");
	expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	await dialog.getByRole("button", {name: "Remove emoji"}).click();
	await expect(tab.getByRole("alert")).toContainText("Refresh");
	await expect(tab.getByRole("button", {name: /^Remove /})).toHaveCount(0);
	await tab.getByRole("button", {name: "Refresh"}).click();
	await expect(tab.getByRole("button", {name: "Remove waving"})).toBeVisible();
	await expect(tab.getByRole("button", {name: "Remove wink"})).toHaveCount(0);
	expect(await tab.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	expect(await page.evaluate(() => window.removed)).toEqual([{
		applicationId: "100000000000000001", serverId: "200000000000000001", serverName: "Lunar",
		id: "300000000000000002", oldName: "wink",
	}]);
});

test("removing an emoji is abandoned on Back and a token draft prevents reopening it", async ({page}) => {
	const tab = await openIcons(page);
	await chooseDestination(page, "Lunar");
	await expect(tab.locator(".ir-footer")).toContainText("Lunar");
	await tab.getByLabel("Filter icons").selectOption("other");
	await tab.getByRole("button", {name: "Remove waving"}).click();
	await expect(page.getByRole("dialog")).toContainText("Lunar");
	await page.goBack();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(tab.locator(".ir-footer")).toContainText("FactoBot");
	await tab.getByLabel("Filter icons").selectOption("other");
	await tab.getByRole("button", {name: "Remove waving"}).click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await page.goBack();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await page.locator("header").getByText("Manage bot").click();
	await page.getByText("Remove token").click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(tab.locator('option[value="other"]')).toBeDisabled();
	await expect(tab.getByRole("button", {name: /^Remove /})).toHaveCount(0);
	expect(await page.evaluate(() => window.removed)).toBeUndefined();
});

test("renaming requires a separate permission and never offers bulk deletion", async ({page}) => {
	const tab = await openIcons(page, "no-rename");
	await expect(tab.locator('option[value="other"]')).toHaveCount(0);
	await expect(tab.getByRole("button", {name: /Unlinked Discord emojis|Desync|Delete/})).toHaveCount(0);
	await expect(tab.getByRole("checkbox", {name: "Nauvis", exact: true})).toBeEnabled();
	expect(await page.evaluate(() => window.externalReads)).toBeUndefined();
});

test("no catalog calmly gives a setup step and refresh picks up new artwork", async ({page}) => {
	await openDashboard(page, "no-packs");
	await page.getByRole("tab", {name: "Emojis"}).click();
	const status = page.getByRole("status").filter({hasText: "No artwork available"});
	await expect(status).toContainText("Chat, notifications and emojis already added keep working");
	await expect(status.getByRole("link", {name: "set up a catalog"})).toHaveAttribute("href", /item-icons\.md/);
	await expect(page.getByRole("tabpanel", {name: "Emojis"}).getByRole("alert")).toHaveCount(0);
	await page.getByRole("button", {name: "Refresh"}).click();
	await expect(page.getByText("Pack 7", {exact: true})).toBeVisible();
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

test("an unreadable pack does not block another source", async ({page}) => {
	await openDashboard(page, "broken-pack");
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(page.getByRole("alert")).toContainText("Couldn’t read the registry");
	await page.getByLabel("Artwork source").selectOption("12");
	await expect(page.getByText("Pack 12", {exact: true})).toBeVisible();
	await expect(page.getByRole("alert")).toHaveCount(0);
});

test("keyboard navigation keeps focus on the artwork source", async ({page}) => {
	const tab = await openIcons(page, "multiple-packs");
	const source = tab.getByLabel("Artwork source");
	await source.press("ArrowDown");
	await expect(tab.getByText("Pack 12", {exact: true})).toBeVisible();
	await expect(source).toBeFocused();
	await source.press("ArrowUp");
	await expect(tab.getByText("Pack 7", {exact: true})).toBeVisible();
	await expect(source).toBeFocused();
});

test("a token draft pauses sync without discarding the artwork source or selection", async ({page}) => {
	const tab = await openIcons(page, "multiple-packs");
	await tab.getByLabel("Artwork source").selectOption("12");
	await selectItems(tab);
	await expect(syncAction(tab)).toBeEnabled();
	await page.getByRole("tab", {name: "Settings"}).click();
	await page.locator("header").getByText("Manage bot").click();
	await page.getByText("Remove token").click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(tab.getByLabel("Artwork source")).toHaveValue("12");
	await expect(syncAction(tab)).toBeDisabled();
	await expect(tab.locator('option[value="other"]')).toBeDisabled();
	await page.getByRole("tab", {name: "Settings"}).click();
	await page.getByText("Undo removal").click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(syncAction(tab)).toBeEnabled();
	await expect(tab.getByText("2 selected")).toBeVisible();
	expect(await page.evaluate(() => window.applied ?? window.review)).toBeUndefined();
});

test("leaving while preflight is pending cancels the direct action", async ({page}) => {
	const tab = await openIcons(page, "delayed");
	await selectItems(tab);
	await syncAction(tab).click();
	await expect(tab.getByText("Checking…")).toBeDisabled();
	await page.getByRole("tab", {name: "Settings"}).click();
	await expect(page.getByRole("tabpanel", {name: "Settings"})).toBeVisible();
	await page.evaluate(() => window.finishPlan());
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(syncAction(tab)).toBeEnabled();
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

test("pack links require permission to open the mod pack", async ({page}) => {
	const tab = await openIcons(page, "no-subscribe");
	await expect(tab.locator(".ir-pack")).toContainText("Pack 7");
	await expect(tab.getByRole("link")).toHaveCount(0);
});

test("without mod pack access the tab makes no inventory requests", async ({page}) => {
	await openDashboard(page, "no-access");
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(page.getByText(/Viewing emojis requires/)).toBeVisible();
	await expect(page.getByRole("switch", {name: "Show quality badges"})).toHaveCount(0);
	expect(await page.evaluate(() => window.packReads)).toBeUndefined();
});

test("missing thumbnails use a placeholder before and after sync", async ({page}) => {
	const tab = await openIcons(page, "");
	await expect(tab.locator(".ir-placeholder")).toHaveCount(3);
	await selectItems(tab);
	await syncAction(tab).click();
	await expect(tab.getByText(/Created 2 emojis/)).toBeVisible();
	await expect(tab.getByLabel("Filter icons")).toHaveValue("item");
	await expect(tab.locator(".ir-placeholder")).toHaveCount(2);
	await tab.getByLabel("Filter icons").selectOption("all");
	await expect(tab.locator(".ir-placeholder")).toHaveCount(3);
});

test("catalog previews never fetch the Clusterio spritesheet", async ({page}) => {
	const sheets = [];
	page.on("request", request => {
		if (request.url().includes("/static/spritesheet.")) { sheets.push(request.url()); }
	});
	const tab = await openIcons(page, "graphics");
	await expect(tab.locator(".ir-sprite img").first()).toBeVisible();
	expect(sheets).toEqual([]);
});

test("stale Graphics thumbnails offer a refresh without submitting an upload", async ({page}) => {
	const dialog = await openIcons(page, "expired-graphics");
	await expect(dialog.getByRole("alert")).toContainText("Refresh to check the latest catalog");
	await dialog.getByRole("button", {name: "Refresh"}).click();
	await expect(dialog.getByRole("alert")).toHaveCount(0);
	await expect(dialog.locator(".ir-sprite img").first()).toBeVisible();
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

for (const width of [1040, 390]) {
	test(`emoji tab at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 900});
		const tab = await openIcons(page, "graphics");
		await tab.getByRole("searchbox").fill("plate");
		await tab.getByRole("checkbox", {name: "Iron plate"}).check();
		await expect(tab.locator(".ir-sprite img").first()).toBeVisible();
		await expect(tab.getByText("Chat preview")).toHaveCount(0);
		await expect(tab.getByText("app emoji slots in use")).toBeVisible();
		await expect(tab.locator(".ir-stats")).toContainText("1,998 of 2,000");
		await tab.getByRole("searchbox").blur();
		await expect(tab.getByRole("combobox", {name: "Instance"})).toHaveCount(0);
		await page.mouse.move(0, 0);
		await expect(page.getByRole("main")).toHaveScreenshot(`emojis-${width}.png`);
	});

	test(`Graphics thumbnails request only visible base icons at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const dialog = await openIcons(page, "graphics");
		await expect(dialog.locator(".ir-footer")).toContainText("Graphics");
		const item = dialog.getByRole("checkbox", {name: "Iron plate"});
		const icon = dialog.locator("label").filter({hasText: "Iron plate"}).locator(".ir-sprite img");
		await expect(icon).toHaveAttribute("src", /^data:image\/png;base64,/);
		const seen = () => page.evaluate(() => window.thumbnails.flatMap(request => request.selection));
		expect((await seen()).length).toBeLessThan(32);
		await item.check();
		await expect(dialog.getByLabel("Item quality")).toHaveCount(0);
		expect((await seen()).some(ref => ref.quality)).toBe(false);
		expect(await page.evaluate(() => window.thumbnails.every(r => r.selection.length <= 16))).toBe(true);
		expect(await page.evaluate(() => window.thumbnails.every(r => r.packId === 7 && !("instanceId" in r))))
			.toBe(true);
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
		expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	});

	test(`sync starts only with the named action at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const dialog = await openIcons(page, "multiple-packs");
		await expect(dialog.getByRole("combobox", {name: "Instance"})).toHaveCount(0);
		await dialog.getByRole("checkbox", {name: "Iron plate"}).check();
		await dialog.getByRole("combobox", {name: "Artwork source"}).selectOption("12");
		await expect(dialog.getByText("Pack 12", {exact: true})).toBeVisible();
		await expect(dialog.getByRole("checkbox", {name: "Iron plate"})).not.toBeChecked();
		await dialog.getByRole("searchbox").fill("processing-unit");
		await expect(dialog.getByRole("checkbox", {name: "Processing unit"})).toBeVisible();
		await dialog.getByRole("searchbox").clear();
		await selectItems(dialog);
		await expect(dialog.getByText("2 selected")).toBeVisible();
		await expect(syncAction(dialog)).toHaveText("Add 2 app emojis");
		expect(await page.evaluate(() => window.applied ?? window.review)).toBeUndefined();
		expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
		await syncAction(dialog).click();
		await expect(dialog.getByText(/Created 2 emojis/)).toBeVisible();
		expect(await page.evaluate(() => window.applied)).toBe("review");
	});
}

for (const width of [1040, 390]) {
	test(`bulk checkbox only toggles matching eligible icons at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const tab = await openIcons(page, "mixed-icons");
		const box = allMatches(tab);
		const list = tab.getByRole("group", {name: "Factorio icons"});
		await expect(tab.getByText("Select pilot")).toHaveCount(0);
		await expect(tab.getByText("Chat preview")).toHaveCount(0);
		await expect(list.getByLabel("Broken", {exact: true}).locator("..").locator(".ir-placeholder")).toBeVisible();
		await tab.getByLabel("Nauvis", {exact: true}).check();
		await expect(box).toHaveJSProperty("indeterminate", true);
		const search = tab.getByRole("searchbox");
		await search.fill("wire");
		await expect(box).not.toBeChecked();
		await box.press("Space");
		await expect(box).toBeChecked();
		await expect(tab.getByText("2 selected", {exact: true})).toBeVisible();
		await search.fill("no-such-icon");
		await expect(box).toBeDisabled();
		await search.clear();
		await tab.getByLabel("Filter icons").selectOption("item");
		await expect(box).toHaveJSProperty("indeterminate", true);
		await box.check();
		await expect(list.getByRole("checkbox", {checked: true})).toHaveCount(5);
		await expect(tab.getByText("6 selected", {exact: true})).toBeVisible();
		await box.uncheck();
		await expect(tab.getByText("1 selected", {exact: true})).toBeVisible();
		await tab.getByRole("button", {name: /1 selected/}).click();
		await expect(list.getByRole("checkbox", {checked: true})).toHaveCount(1);
		await expect(list).toContainText("Nauvis");
		await tab.getByRole("button", {name: "Clear selection"}).click();
		await expect(syncAction(tab)).toHaveCount(0);
		await expect(tab.getByLabel("Filter icons")).toHaveValue("item");
		await tab.getByLabel("Filter icons").selectOption("all");
		await expect(list.getByRole("checkbox", {name: "Nauvis", exact: true})).toBeVisible();
		await selectItems(tab);
		await syncAction(tab).click();
		expect(await page.evaluate(() => window.review.map(r => r.id).sort())).toEqual(
			["copper-plate", "iron-plate", "processing-unit", "wire"]);
		await expect(tab.getByText(/Created 4 emojis/)).toBeVisible();
	});

	test(`server destination has its own capacity and action at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const tab = await openIcons(page);
		await selectItems(tab);
		await chooseDestination(page, "Solar");
		await expect(tab.getByText("server emoji slots in use")).toBeVisible();
		await expect(tab.locator(".ir-stats")).toContainText("32 of 50");
		await expect(tab.getByRole("button", {name: "Clear selection"})).toHaveCount(0);
		await expect(tab.getByLabel("Item quality")).toHaveCount(0);
		await tab.getByRole("checkbox", {name: "Iron plate", exact: true}).check();
		await expect(syncAction(tab)).toHaveText("Add 1 server emoji");
		await chooseDestination(page, "FactoBot");
		await expect(tab.getByText("app emoji slots in use")).toBeVisible();
		expect(await page.evaluate(() => window.applied ?? window.review)).toBeUndefined();
		await chooseDestination(page, "Lunar");
		await tab.getByRole("checkbox", {name: "Iron plate", exact: true}).check();
		await syncAction(tab).click();
		await expect(tab.getByText(/Created 1 emoji/)).toBeVisible();
		await expect(tab.locator(".ir-stats")).toContainText("31 of 50");
		await expect(tab.locator(".ir-list")).toContainText(":iron_plate:");
		expect(await page.evaluate(() => window.job.serverId)).toBe("200000000000000001");
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
		expect(await tab.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	});
}

test("the app remains available when server management is not granted", async ({page}) => {
	const tab = await openIcons(page, "app-only");
	await expect(tab.getByRole("combobox", {name: "Destination"})).toHaveCount(0);
	await expect(tab.getByText("app emoji slots in use")).toBeVisible();
	await expect(tab.getByLabel("Iron plate", {exact: true})).toBeEnabled();
});

test("a missing Graphics thumbnail uses a placeholder instead of unrelated artwork", async ({page}) => {
	const tab = await openIcons(page, "graphics");
	await tab.getByRole("searchbox").fill("sample-0");
	const row = tab.locator(".ir-list label").filter({hasText: "Sample 0"});
	await expect.poll(() => page.evaluate(() => window.thumbnails.flatMap(r => r.selection)
		.some(r => r.id === "sample-0"))).toBe(true);
	await expect(row.locator(".ir-placeholder")).toBeVisible();
	await expect(row.locator("img")).toHaveCount(0);
});

test("unavailable servers and missing permissions never substitute app slots", async ({page}) => {
	for (const reason of ["cannot-create", "missing-server", "other-server"]) {
		const tab = await openIcons(page, reason);
		await chooseDestination(page, "Solar");
		if (reason === "other-server") {
			await selectItems(tab);
			await syncAction(tab).click();
		}
		await expect(tab.getByRole("alert")).toContainText(/Create Expressions|server emojis|Refresh and try/);
		await expect(tab.getByText(/app emoji slots in use/)).toHaveCount(0);
		await expect(tab.getByRole("button", {name: /Add to Solar|Confirm sync/})).toHaveCount(0);
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
	}
});

for (const width of [1040, 390]) {
	test(`mixed base items and locations sync together at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const tab = await openIcons(page, "graphics");
		await allMatches(tab).check();
		await expect(tab.getByText("123 selected")).toBeVisible();
		await tab.getByLabel("Filter icons").selectOption("space-location");
		await expect(tab.getByRole("checkbox", {name: "Nauvis", exact: true})).toBeChecked();
		await tab.getByRole("button", {name: "Clear selection"}).click();
		await tab.getByRole("checkbox", {name: "Nauvis", exact: true}).check();
		await tab.getByLabel("Filter icons").selectOption("item");
		await tab.getByRole("checkbox", {name: "Iron plate", exact: true}).check();
		await syncAction(tab).click();
		await expect(tab.getByText(/Created 2 emojis/)).toBeVisible();
		expect(await page.evaluate(() => window.review)).toEqual([
			{category: "item", id: "iron-plate"}, {category: "space-location", id: "nauvis"},
		]);
	});
}

test("selection over capacity can be reduced and retried on the same page", async ({page}) => {
	const tab = await openIcons(page, "capacity");
	await selectItems(tab);
	await syncAction(tab).click();
	await expect(tab.getByRole("alert")).toContainText("needs 2 slots");
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
	await tab.getByRole("checkbox", {name: "Iron plate", exact: true}).uncheck();
	await syncAction(tab).click();
	await expect(tab.getByText(/Created 1 emoji/)).toBeVisible();
});

test("a completion response alone never marks a row synced", async ({page}) => {
	const tab = await openIcons(page, "unverified");
	await selectItems(tab);
	await syncAction(tab).click();
	await expect(tab.getByText(/Created 2 emojis/)).toBeVisible();
	await expect(tab.locator(".ir-list code")).toHaveCount(0);
	await expect(tab.getByRole("checkbox", {name: "Iron plate", exact: true})).toBeEnabled();
});

test("read-only operators can inspect icons without a sync action", async ({page}) => {
	const dialog = await openIcons(page, "reader");
	await expect(dialog.getByText("Read only")).toBeVisible();
	await expect(dialog.getByText("Select pilot")).toHaveCount(0);
	await expect(allMatches(dialog)).toHaveCount(0);
	await expect(syncAction(dialog)).toHaveCount(0);
	const list = dialog.getByRole("group", {name: "Factorio icons"});
	await expect(list).not.toContainText("Legendary");
	await expect(list).toContainText("Iron plate");
});

test("a recovered server job keeps the correct destination and artwork source after stopping", async ({page}) => {
	await openDashboard(page, "multiple-packs");
	await page.evaluate(() => {
		window.job = {
			id: "job", state: "running", serverId: "200000000000000001", serverName: "Lunar",
			packId: 12, total: 2, created: 1,
		};
	});
	await page.getByRole("tab", {name: "Emojis"}).click();
	const tab = page.getByRole("tabpanel", {name: "Emojis"});
	await tab.getByText("Stop after current icon").click();
	await expect(tab.getByText(/Stopped after 1/)).toBeVisible();
	await expect(tab.locator(".ir-title")).toContainText("Lunar");
	await expect(tab.getByLabel("Artwork source")).toHaveValue("12");
	await expect(tab.getByText("server emoji slots in use")).toBeVisible();
	await selectItems(tab);
	await expect(syncAction(tab)).toHaveText("Add 2 server emojis");
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

test("a sync can be re-opened and stopped between uploads during a token draft", async ({page}) => {
	const dialog = await openIcons(page, "progress");
	await selectItems(dialog);
	await syncAction(dialog).click();
	await expect(dialog.getByText(/1 of 2 uploaded/)).toBeVisible();
	await page.getByRole("tab", {name: "Settings"}).click();
	await expect(dialog).toHaveCount(0);
	await page.locator("header").getByText("Manage bot").click();
	await page.getByText("Remove token").click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(dialog.getByText(/1 of 2 uploaded/)).toBeVisible();
	await dialog.getByText("Stop after current icon").click();
	await expect(dialog.getByText(/Stopped after 1/)).toBeVisible();
	await selectItems(dialog);
	await expect(syncAction(dialog)).toBeDisabled();
	await page.getByRole("tab", {name: "Settings"}).click();
	await page.getByRole("button", {name: "Revert"}).click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(syncAction(dialog)).toBeEnabled();
});

for (const reason of ["stale", "mismatch", "blocked", "expired"]) {
	test(`a ${reason} sync plan cannot start an upload`, async ({page}) => {
		const tab = await openIcons(page, reason);
		await selectItems(tab);
		await syncAction(tab).click();
		await expect(tab.getByRole("alert")).toContainText("Refresh and try again");
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
	});
}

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

test("manual refresh rechecks channels without losing edits", async ({page}) => {
	await openDashboard(page, "outpost");
	await routeButton(page, "Autosaves", "Maintenance").click();
	const refresh = async () => {
		await page.getByText("Manage bot").click();
		await page.getByRole("menuitem", {name: "Refresh"}).click();
	};
	const warning = page.getByRole("button", {name: /Missing View Channel/});
	await refresh();
	await expect(warning).toHaveCount(1);
	await refresh();
	await expect(routingTable(page).getByText("#outpost", {exact: true})).toBeVisible();
	await expect(warning).toHaveCount(0);
	await expect(page.getByTitle("1 change", {exact: true})).toBeVisible();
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

test("channel icons distinguish voice, announcements and stages and survive inheritance", async ({page}) => {
	await openDashboard(page);
	const chat = page.getByRole("combobox", {name: "Discord channel for Default"});
	await chat.press("ArrowDown");
	const menu = page.locator(".ant-select-dropdown");
	await expect(menu.getByText("#chat", {exact: true})).toBeVisible();
	for (const [name, type] of [["lounge", "Voice"], ["news", "Announcement"], ["events", "Stage"]]) {
		await expect(menu.getByText(name, {exact: true}).getByRole("img", {name: `${type} channel`})).toBeVisible();
	}
	await chat.fill("lou");
	await menu.getByText("lounge", {exact: true}).click();
	const routing = page.getByRole("table", {name: "Channel routing"});
	await expect(routing.getByRole("img", {name: "Voice channel"})).toHaveCount(2);
});

test("failed server and channel lists recover without a reload", async ({page}) => {
	await openDashboard(page, "lists");
	const server = page.getByRole("combobox", {name: "Discord server for Default"});
	const chat = page.getByRole("combobox", {name: "Discord channel for Default"});
	await expect(server).toBeDisabled();
	await expect(chat).toBeDisabled();
	await page.clock.fastForward(61_000);
	await expect(server).toBeEnabled();
	await expect(chat).toBeEnabled();
	await chat.press("ArrowDown");
	await expect(page.locator(".ant-select-dropdown").getByText("#outpost", {exact: true})).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.locator(".change-review")).toHaveCount(0);
});

test("pasting another server’s channel exposes stale overrides and allows independent reset", async ({page}) => {
	await openDashboard(page, "move");
	const server = page.getByRole("combobox", {name: "Discord server for Default"});
	await server.press("ArrowDown");
	await server.fill("200000000000000002");
	await page.getByText("#lunar-chat", {exact: true}).click();
	const row = page.getByRole("row", {name: /Dev One/});
	await expect(row).toContainText("#lunar-chat");
	await expect(row.getByRole("button", {name: /#operations belongs to Solar/})).toBeVisible();
	await expect(page.getByTitle("2 changes", {exact: true})).toBeVisible();
	await page.getByRole("combobox", {name: "Maintenance channel for Default"}).press("ArrowDown");
	await page.getByText("#lunar-ops", {exact: true}).click();
	await clearPicker(page, "Maintenance channel for Dev One");
	await expect(row).toContainText("#lunar-ops");
	await expect(row).toContainText("#lunar-chat");
	await expect(row.getByRole("button", {name: /override/})).toHaveCount(0);
	await page.getByRole("button", {name: "Apply"}).click();
	const review = page.getByRole("dialog", {name: "Review 3 changes"});
	await expect(review.getByRole("row", {name: "Dev One Maintenance channel Solar / #operations Inherit"}))
		.toBeVisible();
	await expect(review.getByRole("row", {name: /Dev One Chat channel/})).toHaveCount(0);
});

async function editEvent(page, label) {
	await page.getByRole("combobox", {name: "Event template", exact: true}).press("Enter");
	await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").filter({hasText: label}).click();
	return page.getByLabel(`${label} template`, {exact: true});
}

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
