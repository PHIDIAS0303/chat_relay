import {expect, test} from "@playwright/test";
import {editEvent, openDashboard, openTemplates, routingTable} from "./helpers.js";

const invite = page => page.getByLabel("Player invite", {exact: true});
const access = (page, allowed) => page.evaluate(value => window.setChannelAccess(value), allowed);
const explanation = page => page.getByText(/chat_relay\.channel\.check/);
const button = (page, name) => page.getByRole("button", {name, exact: true});

test("without lookups the routing table distinguishes saved, inherited and cleared channels", async ({page}) => {
	await openDashboard(page, "no-channel-check");
	const row = routingTable(page).getByRole("row", {name: /Dev Two/});
	await expect(row.getByRole("cell")).toHaveText(["Not checked", "Configured", "Inherited"], {useInnerText: true});
	await page.getByRole("combobox", {name: "Discord channel for Dev Two"}).press("Delete");
	await expect(row.getByRole("cell")).toHaveText(["Not checked", "Inherited", "Inherited"], {useInnerText: true});
	await button(page, "Clear default channel").click();
	await expect(row.getByRole("cell")).toHaveText(["Not checked", "No channel", "No channel"], {useInnerText: true});
	await button(page, "Revert").click();
	await expect(row.getByRole("cell")).toHaveText(["Not checked", "Configured", "Inherited"], {useInnerText: true});
	expect(await page.evaluate(() => window.deniedLookups)).toBe(0);
});

for (const [picker, choice, label] of [
	["server", "Off", "Off"],
	["channel", "#operations", "Same as regular"],
]) {
	test(`maintenance stays “${label}” when channel access changes`, async ({page}) => {
		await openDashboard(page);
		const row = routingTable(page).getByRole("row", {name: /Dev One/});
		const maintenance = row.getByRole("cell").last();
		await row.getByRole("combobox", {name: `Discord ${picker} for Dev One`}).press("ArrowDown");
		await page.locator(".ant-select-dropdown:visible").getByText(choice, {exact: true}).click();
		await expect(maintenance.getByText(label, {exact: true})).toBeVisible();
		await access(page, false);
		await expect(explanation(page)).toBeVisible();
		await expect(maintenance.getByText(label, {exact: true})).toBeVisible();
		await access(page, true);
		await expect(explanation(page)).toHaveCount(0);
		await expect(maintenance.getByText(label, {exact: true})).toBeVisible();
		expect(await page.evaluate(() => window.deniedLookups)).toBe(0);
	});
}

test("an interrupted lookup keeps the last channel name and retries for an authorized reader", async ({page}) => {
	await openDashboard(page, "lookup-interrupted");
	const table = routingTable(page);
	const warning = table.getByRole("button", {name: /checked again automatically/});
	await page.clock.fastForward(61_000);
	await expect(warning).toHaveCount(2);
	await expect(table.getByText("#chat", {exact: true})).toHaveCount(2);
	await page.clock.fastForward(61_000);
	await expect(warning).toHaveCount(0);
	await expect(table.getByText("#chat", {exact: true})).toHaveCount(2);
});

test("without channel checks, local invite validation and cancellation still protect the draft", async ({page}) => {
	await openDashboard(page, "no-channel-check");
	const input = invite(page);
	await input.fill("x");
	await input.press("Enter");
	await expect(page.getByText("Invalid settings (1)")).toBeVisible();
	await expect(button(page, "Apply")).toBeDisabled();
	await input.fill("https://discord.gg/welcome");
	await input.press("Enter");
	await expect(input).toHaveValue("welcome");
	await button(page, "Apply").click();
	const review = page.getByRole("dialog");
	await expect(review).toContainText("Player invite");
	await expect(review).not.toContainText("welcome");
	await button(page, "Back to editing").click();
	await expect(input).toHaveValue("welcome");
	expect(await page.evaluate(() => window.saveAttempts)).toBeUndefined();
});

test("an editor can confirm a valid invite without a Discord lookup", async ({page}) => {
	await openDashboard(page, "no-channel-check");
	await invite(page).fill("new-link");
	await invite(page).blur();
	await button(page, "Apply").click();
	await button(page, "Confirm save").click();
	await expect(page.getByRole("dialog")).toBeHidden();
	expect(await page.evaluate(() => window.controllerWrites)).toEqual({"chat_relay.discord_invite": "new-link"});
	expect(await page.evaluate(() => window.deniedLookups)).toBe(0);
});

test("a saved server and invite need no protected requests on load, tab switches or a health tick", async ({page}) => {
	await openDashboard(page, "no-channel-check-server");
	await expect(invite(page)).toHaveValue("welcome");
	await openTemplates(page);
	await page.getByRole("tab", {name: "Settings"}).click();
	await page.clock.fastForward(61_000);
	expect(await page.evaluate(() => window.deniedLookups)).toBe(0);
	await expect(explanation(page)).toHaveCount(1);
	await expect(page.getByRole("button", {name: /checked again automatically/})).toHaveCount(0);
	await expect(page.getByText("Checking channels…", {exact: true})).toHaveCount(0);
});

test("revocation hides Discord names and granting access resolves the current draft", async ({page}) => {
	await openDashboard(page);
	await invite(page).fill("welcome");
	await invite(page).blur();
	await expect(page.getByText("#welcome")).toBeVisible();
	await button(page, "Reset Dev Two to default").click();
	await button(page, "Apply").click();
	const review = page.getByRole("dialog");
	await expect(review).toContainText("Solar / #outpost");
	await access(page, false);
	await expect(review).not.toContainText("Solar");
	await button(page, "Back to editing").click();
	await expect(page.getByText("#welcome")).toHaveCount(0);
	await expect(routingTable(page)).not.toContainText(/Solar|#chat|#operations|#outpost/);
	await expect(page.getByText("FactoBot", {exact: true})).toHaveCount(0);
	await expect(explanation(page)).toBeVisible();
	expect(await page.evaluate(() => window.deniedLookups)).toBe(0);
	await access(page, true);
	await expect(explanation(page)).toHaveCount(0);
	await expect(page.getByText("#welcome")).toBeVisible();
	await expect(routingTable(page).getByText("#chat", {exact: true})).toHaveCount(3);
	await expect(routingTable(page).getByText("#operations", {exact: true})).toHaveCount(3);
	await expect(invite(page)).toHaveValue("welcome");
	await expect(button(page, "Apply")).toBeEnabled();
	expect(await page.evaluate(() => window.saveAttempts)).toBeUndefined();
});

async function confirmWhileChecking(page, code) {
	await page.evaluate(() => { window.holdInvite = true; });
	await invite(page).fill(code);
	await invite(page).blur();
	await page.waitForFunction(() => Boolean(window.finishInvite));
	await button(page, "Apply").click();
	await button(page, "Confirm save").click();
}

async function backDuringSave(page) {
	await openDashboard(page, "commands");
	await page.getByRole("tab", {name: "Commands"}).click();
	await page.getByRole("tab", {name: "Settings"}).click();
	await confirmWhileChecking(page, "welcome");
	await page.goBack();
	await expect(page.getByRole("tabpanel", {name: "Commands"})).toBeVisible();
	await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("leaving Chat Relay for Instances lets an already confirmed invite save finish", async ({page}) => {
	await openDashboard(page, "commands-sidebar");
	await page.getByRole("link", {name: "Instances", exact: true}).click();
	await page.getByRole("link", {name: "Chat Relay", exact: true}).click();
	await confirmWhileChecking(page, "welcome");
	await page.goBack();
	await expect(page).toHaveURL(/\/instances$/);
	await expect(invite(page)).toHaveCount(0);
	await page.evaluate(() => window.finishInvite());
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.discord_invite": "welcome",
	});
	await page.goForward();
	await expect(invite(page)).toHaveValue("welcome");
	expect(await page.evaluate(() => window.saveAttempts)).toBe(1);
});

test("Back leaves a confirmed invite save running while access is unchanged", async ({page}) => {
	await backDuringSave(page);
	await page.evaluate(() => window.finishInvite());
	await expect.poll(() => page.evaluate(() => window.controllerWrites)).toEqual({
		"chat_relay.discord_invite": "welcome",
	});
	await page.goForward();
	await expect(invite(page)).toHaveValue("welcome");
	await expect(page.getByRole("alert")).toHaveCount(0);
	await expect(button(page, "Apply")).toHaveCount(0);
	expect(await page.evaluate(() => window.saveAttempts)).toBe(1);
});

test("revocation still cancels a pending save while Settings is hidden", async ({page}) => {
	await backDuringSave(page);
	await access(page, false);
	await expect(explanation(page)).toBeAttached();
	await page.evaluate(() => window.finishInvite());
	await page.goForward();
	await expect(page.getByRole("alert")).toContainText("Discord lookup access changed. Nothing was saved.");
	await expect(invite(page)).toHaveValue("welcome");
	await expect(button(page, "Apply")).toBeEnabled();
	expect(await page.evaluate(() => window.saveAttempts)).toBeUndefined();
	expect(await page.evaluate(() => window.deniedLookups)).toBe(0);
});

test("revocation during confirmation stops the pending check and lets the editor review again", async ({page}) => {
	await openDashboard(page);
	await confirmWhileChecking(page, "expired");
	await access(page, false);
	await expect(page.getByRole("dialog")).toBeHidden();
	await expect(page.getByRole("alert")).toContainText("Discord lookup access changed. Nothing was saved.");
	await page.evaluate(() => window.finishInvite());
	await expect(invite(page)).toHaveValue("expired");
	expect(await page.evaluate(() => window.saveAttempts)).toBeUndefined();
	await invite(page).fill("replacement");
	await button(page, "Apply").click();
	await button(page, "Confirm save").click();
	await expect(page.getByRole("dialog")).toBeHidden();
	expect(await page.evaluate(() => window.controllerWrites)).toEqual({"chat_relay.discord_invite": "replacement"});
	expect(await page.evaluate(() => window.deniedLookups)).toBe(0);
});

test("Commands can still list roles when the server name cannot be checked", async ({page}) => {
	await openDashboard(page, "commands");
	await access(page, false);
	await page.getByRole("tab", {name: "Commands"}).click();
	const tab = page.getByRole("tabpanel", {name: "Commands"});
	await expect(tab.getByText("Moderators", {exact: true})).toBeVisible();
	await expect(tab.getByText("Not checked (100000000000000001)")).toBeVisible();
	expect(await page.evaluate(() => window.deniedLookups)).toBe(0);
	await access(page, true);
	await expect(tab.getByText("Solar", {exact: true})).toBeVisible();
});

async function holdTestReply(page) {
	await openTemplates(page);
	await editEvent(page, "Player joins");
	await page.evaluate(() => { window.holdTest = true; });
	await page.getByRole("button", {name: /Send test/}).click();
	await button(page, "Send to #chat").click();
	await page.waitForFunction(() => Boolean(window.finishTest));
}

test("a successful test names the destination while the form still has access", async ({page}) => {
	await openDashboard(page);
	await holdTestReply(page);
	await page.evaluate(() => window.finishTest(true));
	await expect(page.getByText("Test sent to Solar / #chat", {exact: true})).toBeVisible();
});

test("a failed test rechecks the channel for a retry while the form still has access", async ({page}) => {
	await openDashboard(page);
	await holdTestReply(page);
	const before = await page.evaluate(() => window.channelChecks);
	await page.evaluate(() => window.finishTest(false));
	await expect(page.getByText("Test failed in #chat", {exact: true})).toBeVisible();
	expect(await page.evaluate(() => window.channelChecks)).toBe(before + 1);
	await expect(button(page, "Send to #chat")).toBeEnabled();
});

for (const ok of [false, true]) {
	test(`leaving Chat Relay still reports test ${ok ? "success" : "failure"} without a lookup`, async ({page}) => {
		await openDashboard(page, "commands-sidebar");
		await page.getByRole("link", {name: "Instances", exact: true}).click();
		await expect(page).toHaveURL(/\/instances$/);
		const backToInstances = await page.evaluate(() => history.length);
		await page.getByRole("link", {name: "Chat Relay", exact: true}).click();
		await holdTestReply(page);
		await page.evaluate(length => history.go(length - history.length), backToInstances);
		await expect(page).toHaveURL(/\/instances$/);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		const before = await page.evaluate(() => window.channelChecks);
		await page.evaluate(result => window.finishTest(result), ok);
		const outcome = ok ? "Test sent" : "Test failed. Check Discord before retrying.";
		await expect(page.getByText(outcome, {exact: true})).toBeVisible();
		expect(await page.evaluate(() => window.channelChecks)).toBe(before);
	});

	test(`a late test ${ok ? "success" : "failure"} cannot reveal or recheck a revoked channel`, async ({page}) => {
		await openDashboard(page);
		await holdTestReply(page);
		await access(page, false);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await page.evaluate(result => window.finishTest(result), ok);
		await page.clock.runFor(50);
		expect(await page.evaluate(() => window.deniedLookups)).toBe(0);
		// Inspect the toast now. Retrying until it expires would miss a brief disclosure.
		expect(await page.getByText(/Test sent to Solar|Test failed in #chat/).count()).toBe(0);
		await access(page, true);
		await expect(page.getByRole("button", {name: /Send test/})).toBeEnabled();
		await expect(page.getByRole("dialog")).toHaveCount(0);
	});
}

test("an invite lookup that finishes after revocation cannot restore the destination", async ({page}) => {
	await openDashboard(page);
	await page.evaluate(() => { window.holdInvite = true; });
	await invite(page).fill("welcome");
	await invite(page).blur();
	await page.waitForFunction(() => Boolean(window.finishInvite));
	await access(page, false);
	await expect(page.getByText("FactoBot", {exact: true})).toHaveCount(0);
	await page.evaluate(() => window.finishInvite());
	await page.clock.runFor(50);
	await expect(page.getByText("#welcome")).toHaveCount(0);
	await expect(invite(page)).toHaveValue("welcome");
});
