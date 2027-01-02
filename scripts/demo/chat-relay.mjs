// Only this adapter knows the plugin's selectors, controller or build commands.
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {expect} from "@playwright/test";
import {clearPicker, openDashboard, routeCheckbox} from "../../visual/helpers.js";
import {withTwoTabs} from "../concurrency/tabs.mjs";
import {
	apply, button, conflictNotice, input, original, prefix, review, saved, settingsAdapter,
} from "../concurrency/settings.mjs";
import {readJson} from "./capture.mjs";

// Read only the fixture's save markers, never the contents of the settings.
export function settingsWrites(view = window) {
	return ["controllerWrites", "instanceWrites", "savedInstances"].filter(key => view[key] !== undefined);
}

async function notifications({browser, source, film}) {
	const page = await browser.newPage({baseURL: "http://dashboard.test", colorScheme: "dark",
		serviceWorkers: "block", viewport: {width: 1088, height: 816}, deviceScaleFactor: 1.5});
	page.setDefaultTimeout(5000);
	await page.routeWebSocket(/.*/, socket => socket.close());
	await openDashboard(page, "move", {root: pathToFileURL(join(source, "dist/visual/")), realTime: true});
	const regular = routeCheckbox(page, "Instance status", "Regular");
	const maintenance = routeCheckbox(page, "Instance status", "Maintenance");
	const notice = page.locator(".cr-notice").filter({has: regular});
	const destination = notice.locator("label", {has: regular});
	const picker = name => page.locator(".ant-select").filter({has: page.getByRole("combobox", {name, exact: true})});
	await clearPicker(page, "Discord channel for Default");
	await page.mouse.move(12, 12);
	await destination.evaluate(el => window.scrollBy(0, el.getBoundingClientRect().top - 128));
	await expect(regular).toHaveAccessibleDescription("#outpost");
	return film(page, async ({cue, click, pause}) => {
		async function scroll(delta) {
			await page.mouse.move(345, 318, {steps: 10});
			for (let n = 0; n < 10; n++) {
				await page.mouse.wheel(0, delta / 10);
				await pause(20);
			}
			await pause(480);
		}
		await cue("Dev Two still routes regular alerts to #outpost.", {focus: destination, highlight: true});
		await pause(2250);
		await cue("Reset Dev Two to use the default channel.");
		await scroll(-630);
		await click(button(page, "Reset Dev Two to default"));
		await pause(690);
		await scroll(630);
		await expect(regular).toHaveAccessibleDescription("No Channel Selected");
		await expect(maintenance).toBeChecked();
		await cue("Check Regular to add a second destination.", {focus: destination, zoom: 1.42});
		await pause(1150);
		await click(destination);
		await expect(regular).toBeChecked();
		await expect(maintenance).toBeChecked();
		await page.mouse.move(435, 180, {steps: 8});
		await cue("Without a regular channel, only maintenance gets alerts.", {focus: destination, highlight: true});
		await pause(2350);
		await cue("Switch the default server to Lunar.", {zoom: 1});
		await scroll(-630);
		await click(picker("Discord server for Default"));
		await pause(780);
		await click(page.locator(".ant-select-item-option").filter({hasText: "Lunar"}));
		await cue("Choose #lunar-chat for regular alerts.");
		await click(picker("Discord channel for Default"));
		await pause(840);
		await click(page.getByText("#lunar-chat", {exact: true}).first());
		await pause(620);
		await scroll(630);
		const skipped = notice.getByText("Maintenance channel skipped for Dev One", {exact: true});
		await expect(skipped).toBeVisible();
		await cue("Dev One’s maintenance channel belongs to the old server.", {focus: skipped, highlight: true});
		await pause(2900);
		await cue("");
		await click(apply(page));
		const dialog = page.getByRole("dialog");
		const delivery = dialog.getByRole("group", {name: "Notification delivery"});
		await expect(dialog.getByRole("row", {name: /Chat channel.*#lunar-chat/})).toBeVisible();
		await expect(delivery).toContainText("Maintenance channel skipped");
		await expect(delivery).not.toContainText("#operations");
		await page.mouse.move(355, 445, {steps: 8});
		await pause(520);
		await expect(delivery).toBeInViewport({ratio: 1});
		await cue("Dev One will get regular alerts only.", {focus: dialog, zoom: 1.24, cover: true});
		await pause(3200);
		expect(await page.evaluate(settingsWrites)).toEqual([]);
		return "The review lists #lunar-chat and flags the skipped maintenance channel. No settings were saved.";
	});
}

async function competingSaves({browser, source, film}) {
	// Load Clusterio from the same locked installation as its plugin.
	const controller = pathToFileURL(join(source, "scripts/concurrency/controller.mjs"));
	const {withController, loadTestPlugins} = await import(controller);
	const plugins = await loadTestPlugins({chat_relay: source});
	const seed = {
		settings: {"controller.autosave_interval": 1},
		instances: [{"instance.id": 1, "instance.name": "Dev One"}],
	};
	const first = "[East]";
	const second = "[West]";
	await withController(plugins, seed, async target => {
		const {config} = target.controller;
		const persisted = async value => {
			expect(config.get(prefix)).toBe(value);
			await expect.poll(async () => (await readJson(config.filepath))[prefix]).toBe(value);
		};
		await withTwoTabs(browser, target, settingsAdapter(first, second), async (a, b) => {
			const {page} = b;
			page.setDefaultTimeout(5000);
			await input(a.page).fill(first);
			await review(a.page);
			await page.setViewportSize({width: 1200, height: 900});
			await input(page).evaluate(el => el.scrollIntoView({block: "center"}));
			const dialog = page.getByRole("dialog");
			const cells = dialog.getByRole("cell");
			const confirm = button(page, "Confirm save");
			await film(page, async ({cue, click, pause}) => {
				await cue("Two tabs start with the same prefix.");
				await pause(1900);
				await cue("Tab B drafts [West].", {focus: input(page), zoom: 1.5});
				await click(input(page));
				await input(page).fill(second);
				await pause(1660);
				await cue("", {zoom: 1});
				await click(apply(page));
				await expect(cells).toHaveText([JSON.stringify(original), JSON.stringify(second)]);
				expect(config.get(prefix)).toBe(original);
				await cue("Tab B reviews the original value.", {focus: dialog, zoom: 1.42});
				await pause(2050);
				await cue("Tab A saves [East] first.", {zoom: 1});
				await b.interleave("prefix", () => click(confirm), () => saved(a.page));
				await expect(conflictNotice(page, "In-game prefix")).toBeVisible();
				await expect(dialog).toBeHidden();
				await expect(input(page)).toHaveValue(second);
				const refused = {label: "prefix", result: "responseError"};
				const accepted = {label: "prefix", result: "response"};
				expect(a.writes).toEqual([accepted]);
				expect(b.writes).toEqual([refused]);
				await persisted(first);
				await pause(700);
				await cue("Tab B keeps its draft.");
				await pause(2700);
				await cue("");
				await click(apply(page));
				await expect(cells).toHaveText([JSON.stringify(first), JSON.stringify(second)]);
				await cue("The new review compares [East] with [West].", {focus: dialog, zoom: 1.42, cover: true});
				await pause(3000);
				await click(confirm);
				await expect(dialog).toBeHidden();
				await expect(apply(page)).toHaveCount(0);
				expect(b.writes).toEqual([refused, accepted]);
				await persisted(second);
				await cue("After confirmation, the controller saves [West].", {
					focus: input(page), zoom: 1.45, highlight: true,
				});
				await pause(2600);
				return "Tab B kept its draft after a concurrent save. " +
					"The temporary controller stored [East], then [West] after a fresh review.";
			});
		});
	});
}

export const demos = {
	notifications: {title: "Notification destinations",
		build: ["exec", "vite", "build", "--config", "visual/vite.config.js"],
		run: notifications},
	concurrency: {title: "Two tabs editing one prefix", build: ["run", "build"], run: competingSaves},
};
