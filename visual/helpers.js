import {fileURLToPath} from "node:url";
import {expect} from "@playwright/test";

// A single pixel keeps proprietary game graphics out of the repository.
export const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
export const labels = [
	"Instance status", "Host connections", "Autosaves", "Player joins", "Player leaves", "Player kicks",
	"Player deaths", "Achievements", "Rocket launched", "Research Complete",
];
export const previewCount = labels.length + 3; // Chat, transfers and reconnects have no separate routing row.

export const routingTable = page => page.getByRole("table", {name: "Channel routing"});

export async function openDashboard(page, outage = "", options = {}) {
	const {root = new URL("../dist/visual/", import.meta.url), realTime = false} = options;
	page.on("pageerror", error => { throw error; });
	// Serve only the built fixture in memory. No controller, Discord or external requests.
	await page.route("**/*", route => {
		const url = new URL(route.request().url());
		const file = url.pathname === "/" ? "/index.html" : url.pathname;
		const sample = /^\/assets\/atlas-sample-[\w-]+\.jpg$/.test(file);
		if (url.hostname !== "dashboard.test" || !(sample || /^\/(index\.html|assets\/[\w-]+\.(js|css))$/.test(file))) {
			return route.abort();
		}
		return route.fulfill({path: fileURLToPath(new URL(file.slice(1), root))});
	});
	// Recorded pointer events and Chromium's compositor must use the same real clock.
	if (!realTime) { await page.clock.install({time: new Date("2026-12-09T08:05:03Z")}); }
	const motion = process.env.COMMANDS_MOTION === "on" ? "&motion=on" : "";
	await page.goto(`/?outage=${outage}${motion}`);
	if (outage.startsWith("no-channel-check")) {
		await expect(routingTable(page).getByRole("row", {name: /Dev Two/})).toBeVisible();
		return;
	}
	if (outage === "new-bot") {
		await expect(page.getByText("Connected", {exact: true})).toBeVisible();
		await page.waitForFunction(() => Boolean(window.replyServers));
		return;
	}
	if (outage === "no-instances" || outage === "hidden-instances") {
		await expect(page.getByRole("row", {name: /Default/}).getByText("#chat", {exact: true})).toBeVisible();
		return;
	}
	await expect(routingTable(page).getByText("#outpost", {exact: true})).toBeVisible();
	if (!/^(missing-regular|missing-both|provider-defaults.*-single)$/.test(outage)) {
		await expect(routingTable(page).getByText("#operations", {exact: true})).toHaveCount(3);
	}
}

/** Open the tab with the message template editor and preview. */
export async function openTemplates(page) {
	await page.getByRole("tab", {name: "Templates"}).click();
	await expect(page.getByRole("tabpanel", {name: "Templates"})).toBeVisible();
}

export async function previewAll(page) {
	await page.getByRole("button", {name: "Preview all events"}).click();
}

export const pluginToggle = (root, name) => root.getByRole("heading", {name, exact: true}).getByRole("button");

export async function editEvent(page, label, plugin) {
	const compact = page.getByRole("combobox", {name: "Choose a template"});
	if (await compact.isVisible()) {
		const name = await compact.locator("option").evaluateAll((options, title) => (
			options.find(option => option.text.startsWith(title)).value
		), label);
		await compact.selectOption(name);
	} else {
		const picker = page.getByRole("complementary");
		if (plugin) {
			const toggle = pluginToggle(picker, plugin);
			if (await toggle.getAttribute("aria-expanded") === "false") { await toggle.click(); }
		}
		await picker.getByRole("button", {name: label, exact: true}).click();
	}
	return page.getByLabel(`${label} template`, {exact: true});
}

export async function clearPicker(page, name) {
	const picker = page.locator(".ant-select").filter({has: page.getByRole("combobox", {name, exact: true})});
	await picker.hover();
	await picker.locator(".ant-select-clear").click();
}

export const routeCheckbox = (page, label, side) => page.getByRole("checkbox", {
	name: `${label} · ${side}`, exact: true,
});
export const bothButton = (page, name) => page.getByRole("group", {name, exact: true})
	.getByRole("button", {name: "Toggle both", exact: true});

export const allMatches = tab => tab.getByRole("checkbox", {name: /Select all matching|Deselect all matching/}).first();

export async function selectItems(tab) {
	await tab.getByRole("button", {name: "All", exact: true}).click();
	await tab.getByLabel("Filter icons").selectOption("item");
	await allMatches(tab).check();
}

export async function openIcons(page, outage) {
	await openDashboard(page, outage);
	expect(await page.evaluate(() => window.packReads)).toBeUndefined();
	await page.getByRole("tab", {name: "Emojis"}).click();
	const dialog = page.getByRole("tabpanel", {name: "Emojis"});
	await expect(dialog.locator(".ir-pack")).toBeVisible();
	await dialog.getByRole("button", {name: "All", exact: true}).click();
	return dialog;
}

export const syncAction = tab => tab.locator(".ir-actions .ir-primary");

export async function chooseDestination(page, name) {
	await page.locator(".ir-title .ant-select-selector").click();
	const option = page.locator(".ant-select-item-option").filter({hasText: name});
	await expect(option.locator(".ant-avatar")).toBeVisible();
	await option.click();
}
