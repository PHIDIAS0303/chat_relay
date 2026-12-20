import {fileURLToPath} from "node:url";
import {test, expect} from "@playwright/test";

// A single pixel keeps proprietary game graphics out of the repository.
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const labels = [
	"Instance status", "Host connections", "Autosaves", "Player joins", "Player leaves", "Player kicks",
	"Player deaths", "Achievements", "Rocket launched", "Research Complete",
];
const previewCount = labels.length + 1; // Chat also has a preview.

async function openDashboard(page, outage = "") {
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
	await expect(page.getByText("#outpost", {exact: true})).toBeVisible();
	await expect(page.getByText("#operations", {exact: true})).toHaveCount(3);
}

test("emoji management works without an instance and keeps settings drafts", async ({page}) => {
	await openDashboard(page, "no-instances");
	const prefix = page.getByRole("textbox", {name: "In-game prefix"});
	await prefix.fill("[Team]");
	const emojis = page.getByRole("tab", {name: "Emojis"});
	await expect(emojis).toBeVisible();
	await emojis.click();
	const tab = page.getByRole("tabpanel", {name: "Emojis"});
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
	const toggle = page.getByRole("switch", {name: "Research Complete", exact: true});
	await expect(toggle).toBeChecked();
	await expect(page.getByRole("switch", {name: /Show research icons|Research finished|Show quality badges/}))
		.toHaveCount(0);
	await toggle.click();
	await page.getByText("Extended preview").click();
	const row = page.getByRole("row", {name: /Research Complete/});
	await expect(row.locator("img")).toHaveJSProperty("naturalWidth", 1);
	await expect(row).toContainText("Mining productivity at level 6");
	await page.getByRole("button", {name: "Save changes"}).click();
	await expect(page.getByRole("row", {name: "Controller Research Complete On Off"})).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.notify_research_finished": "false",
	});
});

for (const width of [1040, 390]) {
	test(`dashboard at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 960});
		await openDashboard(page);
		await page.getByText("Extended preview").click();
		await expect(page.getByText("Both", {exact: true})).toHaveCount(0);
		await page.getByText("Discord", {exact: true}).click();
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
		await expect(header.getByRole("button")).toHaveText(["Manage bot", "Discard changes", "Save changes"]);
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
		await expect(page.getByText("All changes saved")).toBeVisible();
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
	await page.getByRole("button", {name: "Discard changes"}).click();
	await expect(readable).toBeChecked();
	await page.getByText("As typed", {exact: true}).click();
	await page.getByRole("button", {name: "Save changes"}).click();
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
	await page.getByRole("button", {name: "Save changes"}).click();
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
	await page.getByRole("button", {name: "Save changes"}).click();
	await expect(page.getByRole("row", {name: "Controller Ping coordinates Coordinates Off"})).toBeVisible();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites?.["chat_relay.ping_coordinates"])).toBe("off");
	await expect(pings.getByRole("radio", {name: "Off"})).toBeChecked();
});

test("image status links to the enhanced images guide without changing settings", async ({page}) => {
	for (const [outage, status] of [
		["", "No exported images"], ["partial", "Partial image export"],
		["exported", "Images available"], ["artwork", "Images unknown"],
	]) {
		await openDashboard(page, outage);
		const line = page.locator(".cr-status");
		await expect(line).toContainText(status);
		const guide = line.getByRole("link", {name: "Enhanced images guide"});
		await expect(guide).toBeVisible();
		await expect(guide).toHaveAttribute("href",
			"https://github.com/PHIDIAS0303/chat_relay/blob/main/docs/item-icons.md#optional-clusterio-graphics");
		await expect(guide).toHaveAttribute("target", "_blank");
		await expect(guide).toHaveAttribute("rel", /noreferrer/);
		await guide.focus();
		await expect(guide).toBeFocused();
		expect(await page.evaluate(() => window.controllerWrites ?? window.applied)).toBeUndefined();
	}
});

test("reports partial exports and ignores the retired research artwork preference", async ({page}) => {
	await openDashboard(page, "partial");
	await page.getByRole("button", {name: "Partial image export"}).focus();
	const tip = page.getByRole("tooltip");
	await expect(tip).toContainText("Space");
	await expect(tip).not.toContainText(/Research icons|Achievement icons|303/);
	await page.getByText("Extended preview").click();
	const row = page.getByRole("row", {name: /Research Complete/});
	await expect(row.locator("img")).toHaveJSProperty("naturalWidth", 1);
	await expect(row).toContainText("Mining productivity at level 6");
	await expect(page.getByRole("button", {name: "Save changes"})).toBeDisabled();
});

test("keeps mixed join and leave settings until each shared control is changed", async ({page}) => {
	await openDashboard(page, "mixed");
	const label = "Player joins and leaves";
	const both = page.getByRole("checkbox", {name: label, exact: true});
	const route = page.getByRole("checkbox", {name: `Maintenance Only for ${label}`});
	await expect(both).toHaveJSProperty("indeterminate", true);
	await expect(route).toHaveJSProperty("indeterminate", true);
	await expect(page.getByText("All changes saved")).toBeVisible();
	await both.click();
	await expect(page.getByRole("switch", {name: label})).toBeChecked();
	await expect(route).toHaveJSProperty("indeterminate", true);
	await route.click();
	await page.getByRole("button", {name: "Save changes"}).click();
	await page.getByText("Confirm save").click();
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.notify_player_leaves": "true", "chat_relay.maintenance_player_leaves": "true",
	});
});

test("uses an exported achievement directly without requesting the host thumbnail", async ({page}) => {
	await openDashboard(page, "exported");
	await page.getByText("Extended preview").click();
	await expect(page.getByText("Images available")).toBeVisible();
	await expect(page.locator(".cr-achievement img")).toHaveJSProperty("naturalWidth", 1);
	expect(await page.evaluate(() => window.previewRequests ?? 0)).toBe(0);
});

test("an open preview recovers installed artwork after host startup", async ({page}) => {
	await openDashboard(page, "startup");
	await page.getByText("Extended preview").click();
	await expect.poll(() => page.evaluate(() => window.previewRequests)).toBe(1);
	const image = page.locator(".cr-achievement img");
	await expect(image).toHaveCount(0);
	await page.evaluate(icon => {
		window.previewIcon = icon;
		window.dispatchEvent(new Event("game-started"));
	}, png);
	await expect(image).toHaveJSProperty("naturalWidth", 1);
	await expect(page.getByText("All changes saved")).toBeVisible();
});

test("renders the game thumbnail when available and tolerates an older controller", async ({page}) => {
	await page.addInitScript(icon => { window.previewIcon = icon; }, png);
	await openDashboard(page);
	await page.getByText("Extended preview").click();
	const card = page.locator(".cr-achievement");
	const image = card.locator("img");
	await expect(image).toHaveAttribute("src", `data:image/png;base64,${png}`);
	await expect(image).toHaveJSProperty("naturalWidth", 1);
	await page.goto("/?outage=artwork");
	await page.getByText("Extended preview").click();
	await expect(card).toContainText("Getting on track");
	await expect(image).toHaveCount(0);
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
	await page.getByRole("button", {name: "Partial image export"}).focus();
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
		await expect(page.getByRole("button", {name: "Save changes"})).toBeDisabled();
		await page.getByRole("button", {name: "Discard changes"}).click();
		await expect(field).toHaveValue("[Our Discord]");
	}
	await field.fill("  [Our  Chat] ");
	await expect(field).toHaveValue("[Our Chat]");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("a legacy prefix can shrink in place without growing or saving an overlong draft", async ({page}) => {
	await openDashboard(page, "legacy-prefix");
	const field = page.getByLabel("In-game prefix", {exact: true});
	const save = page.getByRole("button", {name: "Save changes"});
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
	await page.getByRole("button", {name: "Save changes"}).click();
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
	const save = page.getByRole("button", {name: "Save changes"});
	await expect(preview).toHaveText("[discord] Ada: Any spare iron plates?");
	await expect(preview.locator("img")).toHaveCount(0);
	await field.fill("[Discord]");
	await expect(preview).toHaveText("[Discord] Ada: Any spare iron plates?");
	const reset = page.getByRole("button", {name: "Reset in-game prefix"});
	await reset.hover();
	await expect(page.getByRole("tooltip")).toHaveText("Reset prefix to [discord]");
	await reset.click();
	await expect(field).toHaveValue("[discord]");
	await expect(save).toBeDisabled();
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
	await expect(page.getByText("All changes saved")).toBeVisible();
	expect(await page.evaluate(() => window.controllerWrites)).toEqual({"chat_relay.in_game_prefix": ""});
	await field.fill("[Team]");
	await page.getByRole("button", {name: "Discard changes"}).click();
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
	await expect(page.getByText("All changes saved")).toBeVisible();
});

test("bot actions and notification guidance are available on demand", async ({page}) => {
	await openDashboard(page);
	await page.locator("header").getByText("Manage bot").click();
	await expect(page.getByRole("menuitem")).toHaveCount(4);
	await expect(page.getByRole("menuitem", {name: "Item icons"})).toHaveCount(0);
	await page.getByText("Remove token").click();
	await page.getByText("Undo removal").click();
	await expect(page.getByText("All changes saved")).toBeVisible();
	await page.getByRole("button", {name: "About Autosaves"}).focus();
	await expect(page.getByRole("tooltip")).toContainText("filename");
});

const allMatches = tab => tab.getByRole("checkbox", {name: /Select all matching|Deselect all matching/});

async function selectItems(tab) {
	await tab.getByLabel("Filter icons").selectOption("item");
	await allMatches(tab).check();
}

async function openIcons(page, outage) {
	await openDashboard(page, outage);
	expect(await page.evaluate(() => window.packReads)).toBeUndefined();
	await page.getByRole("tab", {name: "Emojis"}).click();
	const dialog = page.getByRole("tabpanel", {name: "Emojis"});
	await expect(dialog.getByText("Pack 7", {exact: true})).toBeVisible();
	return dialog;
}

test("no export gives a recovery step and refresh picks up new artwork", async ({page}) => {
	await openDashboard(page, "no-packs");
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(page.getByText(/No artwork available/)).toBeVisible();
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

test("a token draft pauses approval without discarding the artwork source or review", async ({page}) => {
	const tab = await openIcons(page, "multiple-packs");
	await tab.getByLabel("Artwork source").selectOption("12");
	await selectItems(tab);
	await tab.getByText("Review selection").click();
	const confirm = tab.getByText(/Confirm sync/);
	await expect(confirm).toBeEnabled();
	await page.getByRole("tab", {name: "Settings"}).click();
	await page.locator("header").getByText("Manage bot").click();
	await page.getByText("Remove token").click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(tab.getByLabel("Artwork source")).toHaveValue("12");
	await expect(confirm).toBeDisabled();
	await page.getByRole("tab", {name: "Settings"}).click();
	await page.getByText("Undo removal").click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(confirm).toBeEnabled();
	await expect(tab.getByText(/2 uploads · 0 reused/)).toBeVisible();
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

test("without mod pack access the tab makes no inventory requests", async ({page}) => {
	await openDashboard(page, "no-access");
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(page.getByText(/Viewing emojis requires/)).toBeVisible();
	await expect(page.getByRole("switch", {name: "Show quality badges"})).toHaveCount(0);
	expect(await page.evaluate(() => window.packReads)).toBeUndefined();
});

test("missing and failed legacy sheets use a fallback icon in the list and review", async ({page}) => {
	for (const outage of ["", "sheet"]) {
		const tab = await openIcons(page, outage);
		await expect(tab.locator(".ir-placeholder")).toHaveCount(3);
		await selectItems(tab);
		await tab.getByText("Review selection").click();
		await expect(tab.locator(".ir-placeholder")).toHaveCount(2);
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
	}
});

test("a loaded legacy sheet replaces the fallback icon and shows the selected badge", async ({page}) => {
	await openDashboard(page, "sheet");
	await page.route("**/static/spritesheet.*.png", route => route.fulfill({
		body: Buffer.from(png, "base64"), contentType: "image/png",
	}));
	await page.getByRole("tab", {name: "Emojis"}).click();
	const tab = page.getByRole("tabpanel", {name: "Emojis"});
	await tab.getByLabel("Item quality").selectOption("legendary");
	await expect(tab.locator(".ir-badge")).toHaveCount(2);
	await expect(tab.locator(".ir-placeholder")).toHaveCount(0);
});

test("stale Graphics thumbnails offer a refresh without submitting an upload", async ({page}) => {
	const dialog = await openIcons(page, "expired-graphics");
	await expect(dialog.getByRole("alert")).toContainText("Refresh to check the latest export");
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
		await expect(tab.getByText("Free app emoji slots")).toBeVisible();
		await expect(tab.locator(".ir-stats")).toContainText("2,000 / 2,000");
		await tab.getByRole("searchbox").blur();
		await expect(tab.getByRole("combobox", {name: "Instance"})).toHaveCount(0);
		await page.mouse.move(0, 0);
		await expect(page.getByRole("main")).toHaveScreenshot(`emojis-${width}.png`);
	});

	test(`Graphics thumbnails follow the visible rows and selected quality at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const dialog = await openIcons(page, "graphics");
		await expect(dialog.getByText("Graphics", {exact: true})).toBeVisible();
		const item = dialog.getByRole("checkbox", {name: "Iron plate"});
		const icon = dialog.locator("label").filter({hasText: "Iron plate"}).locator(".ir-sprite img");
		await expect(icon).toHaveAttribute("src", /^data:image\/png;base64,/);
		const base = await icon.getAttribute("src");
		const seen = () => page.evaluate(() => window.thumbnails.flatMap(request => request.selection));
		expect((await seen()).length).toBeLessThan(32);
		await dialog.getByLabel("Item quality").selectOption("legendary");
		await expect(icon).toHaveAttribute("src", /^data:image\/png;base64,/);
		expect(await icon.getAttribute("src")).not.toBe(base);
		await item.check();
		await dialog.getByText("Review selection").click();
		await expect(dialog.getByText("Confirm sync (1 upload)")).toBeVisible();
		await expect(dialog.locator(".ir-list .ir-sprite img")).toHaveAttribute("src", /^data:image\/png;base64,/);
		expect((await seen()).filter(ref => ref.id === "iron-plate" && ref.quality)).toHaveLength(1);
		expect(await page.evaluate(() => window.thumbnails.every(r => r.selection.length <= 16))).toBe(true);
		expect(await page.evaluate(() => window.thumbnails.every(r => r.packId === 7 && !("instanceId" in r))))
			.toBe(true);
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
		expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	});

	test(`reviewing item icons needs explicit approval at ${width}px`, async ({page}) => {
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
		await expect(dialog.getByLabel("Item quality")).toBeDisabled();
		await dialog.getByText("Review selection").click();
		await expect(dialog.getByText(/2 uploads · 0 reused/)).toBeVisible();
		expect(await page.evaluate(() => window.iconPack)).toBe(12);
		expect(await page.evaluate(() => window.review)).toEqual([
			{category: "item", id: "iron-plate"}, {category: "item", id: "processing-unit"},
		]);
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
		expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
		await dialog.getByText("Confirm sync", {exact: false}).click();
		await expect(dialog.getByText(/Created 2 icons/)).toBeVisible();
		expect(await page.evaluate(() => window.applied)).toBe("review");
	});
}

for (const width of [1040, 390]) {
	test(`bulk checkbox only toggles matching eligible icons at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const tab = await openIcons(page, "mixed-icons");
		const box = allMatches(tab);
		const list = tab.getByRole("group", {name: "Exported icons"});
		await expect(tab.getByText("Select pilot")).toHaveCount(0);
		await expect(tab.getByText("Chat preview")).toHaveCount(0);
		await expect(list.getByLabel("Broken").locator("..").locator(".ir-placeholder")).toBeVisible();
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
		await expect(list.getByRole("checkbox", {checked: true})).toHaveCount(4);
		await expect(tab.getByText("5 selected", {exact: true})).toBeVisible();
		await box.uncheck();
		await expect(tab.getByText("1 selected", {exact: true})).toBeVisible();
		await tab.getByLabel("Filter icons").selectOption("selected");
		await expect(list.getByRole("checkbox", {checked: true})).toHaveCount(1);
		await expect(list).toContainText("Nauvis");
		await tab.getByRole("button", {name: "Clear selection"}).click();
		await expect(tab.getByText("Review selection")).toBeDisabled();
		await expect(tab.getByLabel("Filter icons")).toHaveValue("all");
		await expect(list.getByLabel("Nauvis")).toBeVisible();
		await selectItems(tab);
		await tab.getByText("Review selection").click();
		expect(await page.evaluate(() => window.review.map(r => r.id).sort())).toEqual(
			["copper-plate", "iron-plate", "processing-unit", "wire"]);
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
		await tab.getByText("Back", {exact: true}).click();
		await expect(allMatches(tab)).toBeChecked();
		await tab.getByText("Review selection").click();
		await tab.getByText("Confirm sync (4 uploads)").click();
		await expect(tab.getByText(/Created 4 icons/)).toBeVisible();
	});

	test(`server destination has its own capacity and confirmation at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const tab = await openIcons(page, "no-instances");
		const destination = tab.getByRole("combobox", {name: "Destination"});
		await expect(destination).toHaveValue("");
		await tab.getByLabel("Iron plate", {exact: true}).check();
		await destination.selectOption({label: "Server · Solar"});
		await expect(tab.getByText("Free server emoji slots")).toBeVisible();
		await expect(tab.locator(".ir-footer")).toContainText("Server 100000000000000001");
		await expect(tab.locator(".ir-stats")).toContainText("32 / 50");
		await expect(tab.getByLabel("Iron plate", {exact: true})).not.toBeChecked();
		await tab.getByLabel("Item quality").selectOption("legendary");
		await tab.getByLabel("Iron plate", {exact: true}).check();
		await tab.getByText("Review selection").click();
		await expect(tab.getByText(/Server Solar .*Pack 7/)).toBeVisible();
		await expect(tab.getByText(/31 server emoji slots left/)).toBeVisible();
		await expect(tab.getByText(/everyone on Solar/)).toBeVisible();
		expect(await page.evaluate(() => window.destination)).toBe("100000000000000001");
		expect(await page.evaluate(() => window.review[0].quality)).toBe("legendary");
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
		expect(await tab.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
		await destination.selectOption("");
		await expect(tab.getByText(/Add to Solar/)).toHaveCount(0);
		await expect(tab.getByText("Free app emoji slots")).toBeVisible();
		await destination.selectOption({label: "Server · Lunar"});
		await tab.getByLabel("Processing unit", {exact: true}).check();
		await tab.getByText("Review selection").click();
		await tab.getByRole("button", {name: /Add to Lunar/}).click();
		await expect(tab.getByText(/Created 1 icon/)).toBeVisible();
		expect(await page.evaluate(() => window.job.serverId)).toBe("200000000000000001");
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	});
}

test("the app remains available when server management is not granted", async ({page}) => {
	const tab = await openIcons(page, "app-only");
	await expect(tab.getByRole("combobox", {name: "Destination"})).toHaveCount(0);
	await expect(tab.getByText("Free app emoji slots")).toBeVisible();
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
		await tab.getByLabel("Destination").selectOption({label: "Server · Solar"});
		if (reason === "other-server") {
			await selectItems(tab);
			await tab.getByText("Review selection").click();
		}
		await expect(tab.getByRole("alert")).toContainText(/Create Expressions|server emojis|Refresh and review/);
		await expect(tab.getByText(/Free app emoji slots/)).toHaveCount(0);
		await expect(tab.getByRole("button", {name: /Add to Solar|Confirm sync/})).toHaveCount(0);
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
	}
});

test("quality is an upload choice only and synced variants need no switch", async ({page}) => {
	const tab = await openIcons(page, "badged");
	await tab.getByLabel("Filter icons").selectOption("item");
	await expect(allMatches(tab)).toBeDisabled();
	await tab.getByLabel("Item quality").selectOption("legendary");
	await expect(tab.getByLabel("Iron plate", {exact: true})).toBeDisabled();
	await expect(tab.getByLabel("Processing unit", {exact: true})).toBeEnabled();
	await expect(tab.getByRole("switch", {name: "Show quality badges"})).toHaveCount(0);
	await expect(page.getByRole("button", {name: "Save changes"})).toBeDisabled();
	expect(await page.evaluate(() => window.controllerWrites ?? window.review ?? window.applied)).toBeUndefined();
});

for (const width of [1040, 390]) {
	test(`locations and quality have independent selection and a mixed review at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 850});
		const dialog = await openIcons(page, "synced");
		const filter = dialog.getByLabel("Filter icons");
		await dialog.getByLabel("Item quality").selectOption("legendary");
		await filter.selectOption("space-location");
		await allMatches(dialog).check();
		await expect(dialog.getByText(/1 selected/)).toBeVisible();
		await filter.selectOption("item");
		await dialog.getByLabel("Processing unit", {exact: true}).check();
		await expect(dialog).not.toContainText("Show quality badges");
		await expect(dialog.locator(".ir-picked").filter({hasText: "Legendary"})).toHaveCount(1);
		await dialog.getByText("Review selection").click();
		await expect(dialog.getByText(/2 uploads · 0 reused/)).toBeVisible();
		expect(await page.evaluate(() => window.review)).toEqual([
			{category: "item", id: "processing-unit", quality: "legendary"}, {category: "space-location", id: "nauvis"},
		]);
		expect(await page.evaluate(() => window.applied)).toBeUndefined();
		expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	});
}

test("a bulk review exceeding available slots cannot be confirmed", async ({page}) => {
	const dialog = await openIcons(page, "capacity");
	await selectItems(dialog);
	await dialog.getByText("Review selection").click();
	await expect(dialog.getByText(/Short by 1/)).toBeVisible();
	await expect(dialog.getByText(/Confirm sync/)).toBeDisabled();
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

test("a partial bulk review cannot be approved", async ({page}) => {
	const dialog = await openIcons(page, "mismatch");
	await selectItems(dialog);
	await dialog.getByText("Review selection").click();
	await expect(dialog.getByRole("alert")).toContainText("Refresh and review");
	await expect(dialog.getByText(/Confirm sync/)).toHaveCount(0);
});

test("read-only operators can inspect icons without starting a review", async ({page}) => {
	const dialog = await openIcons(page, "reader");
	await expect(dialog.getByText("Read only")).toBeVisible();
	await expect(dialog.getByText("Select pilot")).toHaveCount(0);
	await expect(allMatches(dialog)).toHaveCount(0);
	await dialog.getByLabel("Item quality").selectOption("legendary");
	const list = dialog.getByRole("group", {name: "Exported icons"});
	await expect(list).toContainText("Legendary");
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
	await expect(tab.getByText(/Sync stopped after 1/)).toBeVisible();
	await expect(tab.getByLabel("Destination")).toHaveValue("200000000000000001");
	await expect(tab.getByLabel("Artwork source")).toHaveValue("12");
	await expect(tab.getByText("Free server emoji slots")).toBeVisible();
	await selectItems(tab);
	await tab.getByText("Review selection").click();
	await expect(tab.getByText(/Server Lunar .*Pack 12/)).toBeVisible();
	expect(await page.evaluate(() => window.applied)).toBeUndefined();
});

test("a sync can be re-opened and stopped between uploads during a token draft", async ({page}) => {
	const dialog = await openIcons(page, "progress");
	await selectItems(dialog);
	await dialog.getByText("Review selection").click();
	await dialog.getByText(/Confirm sync/).click();
	await expect(dialog.getByText(/1 of 2 uploaded/)).toBeVisible();
	await page.getByRole("tab", {name: "Settings"}).click();
	await expect(dialog).toHaveCount(0);
	await page.locator("header").getByText("Manage bot").click();
	await page.getByText("Remove token").click();
	await page.getByRole("tab", {name: "Emojis"}).click();
	await expect(dialog.getByText(/1 of 2 uploaded/)).toBeVisible();
	await dialog.getByText("Stop after current icon").click();
	await expect(dialog.getByText(/Sync stopped after 1/)).toBeVisible();
	await selectItems(dialog);
	await expect(dialog.getByText("Review selection")).toBeDisabled();
	await page.getByRole("button", {name: "Discard changes"}).click();
	await expect(dialog.getByText("Review selection")).toBeEnabled();
});

test("expired icon reviews cannot be submitted", async ({page}) => {
	const dialog = await openIcons(page);
	await selectItems(dialog);
	await dialog.getByText("Review selection").click();
	await expect(dialog.getByText(/Confirm sync/)).toBeEnabled();
	await page.clock.fastForward(301000);
	await expect(dialog.getByText(/Confirm sync/)).toBeDisabled();
	await expect(dialog.getByRole("alert")).toContainText("Review expired");
});

test("a changed export blocks approval", async ({page}) => {
	const dialog = await openIcons(page, "stale");
	await selectItems(dialog);
	await dialog.getByText("Review selection").click();
	await expect(dialog.getByRole("alert")).toContainText("Refresh and review");
	await expect(dialog.getByText(/Confirm sync/)).toHaveCount(0);
});

test("every switch and maintenance checkbox has its own reviewed change", async ({page}) => {
	await openDashboard(page);
	const combined = labels.filter(label => !["Player joins", "Player leaves"].includes(label));
	for (const label of [...combined, "Player joins and leaves"]) {
		await page.getByRole("switch", {name: label, exact: true}).click();
		await page.getByRole("checkbox", {name: `Maintenance Only for ${label}`, exact: true}).click();
	}
	await page.getByRole("button", {name: "Save changes"}).click();
	const review = page.getByRole("dialog", {name: `Review ${labels.length * 2} changes`});
	await expect(review.getByRole("rowheader")).toHaveCount(labels.length * 2);
	for (const label of labels) {
		await expect(review.getByRole("rowheader").filter({hasText: label})).toHaveCount(2);
		const enabled = label === "Autosaves" ? "Off On" : "On Off";
		const routed = ["Instance status", "Host connections", "Autosaves"].includes(label) ? "On Off" : "Off On";
		await expect(review.getByRole("row", {name: `Controller ${label} ${enabled}`, exact: true})).toBeVisible();
		await expect(review.getByRole("row", {
			name: `Controller ${label} · Maintenance Only ${routed}`, exact: true,
		})).toBeVisible();
	}
	await review.getByText("Back to editing").click();
	await page.getByText("Discard changes").click();
	await expect(page.getByText("All changes saved")).toBeVisible();
});

test("manual refresh rechecks channels without losing edits", async ({page}) => {
	await openDashboard(page, "outpost");
	await page.getByRole("switch", {name: "Autosaves"}).click();
	const refresh = async () => {
		await page.getByText("Manage bot").click();
		await page.getByRole("menuitem", {name: "Refresh"}).click();
	};
	const warning = page.getByRole("button", {name: /Missing View Channel/});
	await refresh();
	await expect(warning).toHaveCount(1);
	await refresh();
	await expect(page.getByText("#outpost", {exact: true})).toBeVisible();
	await expect(warning).toHaveCount(0);
	await expect(page.getByText("1 change")).toBeVisible();
});

test("review blocks refused invites and shows channel names without exposing codes", async ({page}) => {
	await openDashboard(page);
	const invite = page.getByLabel("Player invite");
	const save = page.getByRole("button", {name: "Save changes"});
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
	await page.getByRole("button", {name: "Save changes"}).click();
	const review = page.getByRole("dialog", {name: "Review 1 change"});
	await expect(review.getByRole("row", {name: "Controller Bot token Hidden Set new token"})).toBeVisible();
	await expect(review).not.toContainText("mock.private.token");
	await page.clock.fastForward(61_000);
	await review.getByText("Confirm save").click();
	await expect(page.getByText("All changes saved")).toBeVisible();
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
	await expect(page.getByText("All changes saved")).toBeVisible();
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
	await expect(page.getByText("2 changes")).toBeVisible();
	await page.getByRole("combobox", {name: "Maintenance channel for Default"}).press("ArrowDown");
	await page.getByText("#lunar-ops", {exact: true}).click();
	await row.getByRole("button", {name: "Clear maintenance override for Dev One"}).click();
	await expect(row).toContainText("#lunar-ops");
	await expect(row).toContainText("#lunar-chat");
	await expect(row.getByRole("button", {name: /override/})).toHaveCount(0);
	await page.getByRole("button", {name: "Save changes"}).click();
	const review = page.getByRole("dialog", {name: "Review 3 changes"});
	await expect(review.getByRole("row", {name: "Dev One Maintenance channel Solar / #operations Inherit"}))
		.toBeVisible();
	await expect(review.getByRole("row", {name: /Dev One Chat channel/})).toHaveCount(0);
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
	await expect(lines.filter({hasText: ":floppy_disk:"}).locator("strong code")).toHaveText("_autosave2.zip");
	await toggle.click();
	await expect(lines).toHaveCount(0);
});

test("invalid drafts block save and test, while clearing restores the default", async ({page}) => {
	await openDashboard(page);
	const field = page.getByLabel("Message template");
	const save = page.getByRole("button", {name: "Save changes"});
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
