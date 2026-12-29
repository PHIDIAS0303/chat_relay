import {test, expect} from "@playwright/test";
import {encodeOverride} from "../lib/templateMode.ts";
import {editEvent, openDashboard, openTemplates} from "./helpers.js";

async function hoverField(page, name) {
	const token = page.locator(`.cr-template-mirror [data-field="${name}"]`).first();
	await page.locator("#cr-template").evaluate(el => el.scrollIntoView({block: "center"}));
	await token.waitFor({state: "visible"});
	const box = await token.boundingBox();
	expect(box).toBeTruthy();
	await page.mouse.move(box.x + 5, box.y + box.height / 2);
	return page.locator(".cr-preview-card .cr-message mark");
}

for (const width of [1040, 390]) {
	test(`defaults stay inherited and hover follows the actual field at ${width}px`, async ({page}) => {
		await page.setViewportSize({width, height: 940});
		await openDashboard(page);
		await openTemplates(page);
		const field = page.getByLabel("Message template", {exact: true});
		const button = page.getByRole("button", {name: "{instance_name}", exact: true});
		await expect(button).toHaveAttribute("aria-pressed", "true");
		await expect(await hoverField(page, "instance_name")).toHaveText("Nauvis Hub");
		await field.fill("Nauvis Hub {instance_name} {instance_name} {content}");
		await expect(await hoverField(page, "instance_name")).toHaveText(["Nauvis Hub", "Nauvis Hub"]);
		await button.click();
		await expect(field).toHaveValue("Nauvis Hub {content}");
		await expect(button).toHaveAttribute("aria-pressed", "false");
		await field.press("Home");
		await button.press("Enter");
		await expect(field).toHaveValue("{instance_name} Nauvis Hub {content}");
		await page.getByRole("button", {name: "Revert"}).click();
		const save = await editEvent(page, "Autosaves");
		await expect(save).toHaveValue("Autosave complete · {filename}");
		await expect(await hoverField(page, "filename")).toHaveText("_autosave2.zip");
		await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
		await save.fill("Saved {filename}");
		await expect(page.locator(".cr-preview-card .cr-message")).toContainText("[Gleba] Saved _autosave2.zip");
		await page.getByRole("button", {name: "Restore default"}).click();
		await expect(save).toHaveValue("Autosave complete · {filename}");
		await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
		expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	});
}

for (const [title, plugin, key] of [
	["Player joins", undefined, "chat_relay.template_player_joins"],
	["Platform Transfer Complete", "surface export", "chat_relay.plugin_templates"],
]) {
	test(`typing the default over a saved ${title} override restores inheritance`, async ({page}) => {
		await openDashboard(page, "platform-arrival");
		await openTemplates(page);
		const field = await editEvent(page, title, plugin);
		const inherited = await field.inputValue();
		const apply = page.getByRole("button", {name: "Apply"});
		const item = page.getByRole("complementary").getByRole("button", {name: title, exact: true});
		const save = async () => {
			await apply.click();
			await page.getByRole("button", {name: "Confirm save"}).click();
			await expect(apply).toHaveCount(0);
		};
		await field.fill(`${inherited}!`);
		await save();
		await expect(item).toContainText("Custom");
		const stored = await page.evaluate(() => window.controllerWrites);
		await field.press("Control+End");
		await field.press("Backspace");
		await expect(field).toHaveValue(inherited);
		await field.press("?");
		await expect(field).toHaveValue(`${inherited}?`);
		await page.getByRole("button", {name: "Revert"}).click();
		await expect(field).toHaveValue(`${inherited}!`);
		await field.fill(inherited);
		await apply.click();
		await expect(page.getByRole("dialog").getByRole("cell").last()).toHaveText("Default");
		await page.getByRole("button", {name: "Back to editing"}).click();
		expect(await page.evaluate(() => window.controllerWrites)).toEqual(stored);
		await save();
		await expect(item).not.toContainText("Custom");
		await expect(field).toHaveValue(inherited);
		await expect(page.getByRole("button", {name: "Restore default"})).toBeDisabled();
		expect(await page.evaluate(() => window.controllerWrites)).toEqual({[key]: ""});
	});
}

test("matching words stay custom until the shared layout also matches", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const field = await editEvent(page, "Player joins");
	const inherited = await field.inputValue();
	const layout = page.getByRole("switch", {name: "Use shared layout"});
	const apply = page.getByRole("button", {name: "Apply"});
	await layout.click();
	await apply.click();
	await page.getByRole("button", {name: "Confirm save"}).click();
	await expect(apply).toHaveCount(0);
	await expect(layout).not.toBeChecked();
	await expect(field).toHaveValue(inherited);
	const item = page.getByRole("complementary").getByRole("button", {name: "Player joins", exact: true});
	await expect(item).toContainText("Custom");
	await layout.click();
	await apply.click();
	await expect(page.getByRole("dialog").getByRole("cell").last()).toHaveText("Default");
	await page.getByRole("button", {name: "Confirm save"}).click();
	await expect(item).not.toContainText("Custom");
	await expect(layout).toBeChecked();
});

test("undo and switching the layout back leave a default inherited", async ({page}) => {
	await openDashboard(page, "platform-arrival");
	await openTemplates(page);
	for (const [title, plugin] of [["Player joins"], ["Platform Transfer Complete", "surface export"]]) {
		const field = await editEvent(page, title, plugin);
		const inherited = await field.inputValue();
		await field.press("Control+End");
		await field.press("!");
		const apply = page.getByRole("button", {name: "Apply"});
		await expect(apply).toBeVisible();
		await field.press("Control+z");
		await expect(field).toHaveValue(inherited);
		await expect(apply).toHaveCount(0);
		const toggle = page.getByRole("switch", {name: "Use shared layout"});
		await toggle.click();
		await expect(apply).toBeVisible();
		await toggle.click();
		await expect(apply).toHaveCount(0);
	}
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

for (const end of ["Revert", "Apply"]) {
	test(`a cleared inherited field recovers after ${end} of another edit`, async ({page}) => {
		await openDashboard(page, "platform-arrival");
		await openTemplates(page);
		await page.getByLabel("Message template", {exact: true}).fill("Test {content}");
		const field = end === "Revert" ? await editEvent(page, "Player joins")
			: await editEvent(page, "Platform Transfer Complete", "surface export");
		const inherited = await field.inputValue();
		await field.fill("");
		await expect(field).toHaveValue("");
		await page.getByRole("button", {name: end, exact: true}).click();
		if (end === "Apply") { await page.getByText("Confirm save").click(); }
		await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
		await expect(field).toHaveValue(inherited);
		await expect(page.getByRole("button", {name: "Restore default"})).toBeDisabled();
	});
}

test("a plugin clock uses the preview time and highlights the body and layout together", async ({page}) => {
	await openDashboard(page, "plugin-clock");
	await openTemplates(page);
	const field = await editEvent(page, "Arrival", "statistics");
	await expect(field).toHaveValue("{ship} reached {instance_name} at {utctime:T}");
	await page.clock.fastForward(10_000);
	await expect(await hoverField(page, "ship")).toHaveText("Odyssey");
	await expect(await hoverField(page, "instance_name")).toHaveText(["Nauvis Hub", "Nauvis Hub"]);
	await expect(await hoverField(page, "utctime")).toHaveText(/08:05:1\d/);
});

test("accepting changed plugin fields preserves an explicit template matching the new default", async ({page}) => {
	await openDashboard(page, "provider-schema");
	await openTemplates(page);
	const field = await editEvent(page, "Session ended", "statistics");
	const text = "{player} built {built}";
	await expect(field).toHaveValue(text);
	await page.getByRole("button", {name: "Use this template"}).click();
	await page.getByRole("button", {name: "Apply"}).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("updated fields");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	await dialog.getByRole("button", {name: "Confirm save"}).click();
	await expect(page.getByRole("button", {name: "Apply"})).toHaveCount(0);
	const saved = await page.evaluate(() => window.controllerWrites["chat_relay.plugin_templates"]);
	expect(JSON.parse(saved)).toEqual({
		"statistics.session_ended": {schema: "built:number,player:string", override: encodeOverride(text, true)},
	});
	await page.evaluate(() => {
		window.nextWording = "{player} placed {built} items";
		window.dispatchEvent(new Event("focus"));
	});
	await expect(field).toHaveValue(text);
	await page.getByRole("button", {name: "Restore default"}).click();
	await expect(field).toHaveValue("{player} placed {built} items");
});

test("a plugin’s inherited template uses field names and highlights its example", async ({page}) => {
	await openDashboard(page, "provider-variables");
	await openTemplates(page);
	await page.getByLabel("Message template", {exact: true}).fill("{instance_name} - {instance_modpack} {content}");
	const field = await editEvent(page, "Session ended", "statistics");
	await expect(field).toHaveValue("{player} built {built} (score {score})");
	await expect(await hoverField(page, "built")).toHaveText("1,250");
	await field.fill("{plugin.built} and {built} by {player}");
	await page.getByRole("button", {name: "Insert {built} in session ended"}).click();
	await expect(field).toHaveValue("and by {player}");
});

test("editable defaults keep the source on a content-only layout and isolate chat content", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await page.getByLabel("Message template", {exact: true}).fill("{content}");
	// Both screens contain {content}. Wait for the shared editor to be replaced before measuring it.
	const chat = await editEvent(page, "Player chat");
	await expect(chat).toHaveValue("**`{user}`**: {content}");
	const body = await hoverField(page, "content");
	await expect(body.first()).toContainText("Copper is running low");
	expect((await body.allTextContents()).join("")).not.toContain("Ada");
	const field = await editEvent(page, "Instance status");
	await expect(field).toHaveValue("**INSTANCE {instance_name} {status}**");
	await field.press("End");
	await field.press("!");
	await expect(page.locator(".cr-preview-card .cr-message")).toHaveText("INSTANCE Vulcanus STARTED!");
	await expect(await hoverField(page, "status")).toHaveText("STARTED");
	await expect(await editEvent(page, "Host connections")).toHaveValue("**HOST {host_name} {status}**");
});

test("Inline code styles a selected field, toggles off and leaves drafts recoverable", async ({page}) => {
	await openDashboard(page, "provider-variables");
	await openTemplates(page);
	const field = await editEvent(page, "Session ended", "statistics");
	const code = page.getByRole("button", {name: "Inline code", exact: true});
	await expect(code).toBeVisible();
	await field.focus();
	await field.evaluate(area => area.setSelectionRange(1, 7));
	await code.click();
	await expect(field).toHaveValue("`{player}` built {built} (score {score})");
	await expect(page.locator(".cr-preview-card .cr-message code")).toHaveText("Ada");
	await expect(await hoverField(page, "player")).toHaveText("Ada");
	await code.press("Enter");
	await expect(field).toHaveValue("{player} built {built} (score {score})");
	await field.fill("x".repeat(199));
	await field.selectText();
	await code.click();
	await expect(page.getByText(/would exceed the 200-character limit/)).toBeVisible();
	await field.fill("Try {player}");
	await field.press("End");
	await code.click();
	await expect(field).toHaveValue("Try `{player}`");
	await page.getByRole("button", {name: "Revert"}).click();
	await expect(field).toHaveValue("{player} built {built} (score {score})");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});
