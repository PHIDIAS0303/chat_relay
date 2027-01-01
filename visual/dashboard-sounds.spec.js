import {expect, test} from "@playwright/test";
import {openDashboard, openTemplates} from "./helpers.js";

const manage = page => page.getByRole("button", {name: "Manage bot"});
const sounds = page => page.getByRole("switch", {name: "Dashboard sounds"});

async function openMenu(page) {
	await manage(page).click();
	await expect(sounds(page)).toBeVisible();
}

async function closeMenu(page) {
	await page.keyboard.press("Escape");
	await expect(sounds(page)).toBeHidden();
}

async function toggleSounds(page) {
	await openMenu(page);
	await sounds(page).click();
	await closeMenu(page);
}

// The demo's click includes the button release. Its key sound is a single, shorter tap.
const click = 128;
const key = 71;
const played = page => page.evaluate(() => window.effects.map(effect => effect.ms));
const prefix = page => page.getByLabel("In-game prefix", {exact: true});
const revert = page => page.getByRole("button", {name: "Revert", exact: true});

// Observe Chromium's own audio engine without substituting a player or recording the user's output.
test.beforeEach(async ({page}) => {
	await page.addInitScript(() => {
		window.contexts = [];
		window.effects = [];
		window.AudioContext = class extends AudioContext {
			constructor(...args) {
				super(...args);
				window.contexts.push(this);
			}
		};
		const connected = new WeakSet();
		const connect = AudioNode.prototype.connect;
		AudioNode.prototype.connect = function(destination, ...args) {
			const result = connect.call(this, destination, ...args);
			if (destination === this.context.destination) { connected.add(this); }
			return result;
		};
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function(...args) {
			const result = start.apply(this, args);
			if (!connected.has(this)) { return result; }
			const data = this.buffer.getChannelData(0);
			window.effects.push({ms: Math.round(this.buffer.duration * 1000), peak: Math.max(...data.map(Math.abs))});
			return result;
		};
	});
});

test("ordinary editing and Revert stay silent by default and leave the saved prefix intact", async ({page}) => {
	await openDashboard(page);
	const field = prefix(page);
	const original = await field.inputValue();
	await field.fill("[ab]");
	await field.press("ArrowLeft");
	await field.press("x");
	await expect(field).toHaveValue("[abx]");
	await revert(page).click();
	await expect(field).toHaveValue(original);
	expect(await page.evaluate(() => window.contexts.length)).toBe(0);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("turning sounds on is a browser choice and leaves no unsaved settings", async ({page}) => {
	await openDashboard(page);
	await manage(page).press("Enter");
	await expect(page.getByRole("menuitem", {name: "Refresh"})).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(sounds(page)).toBeFocused();
	await expect(sounds(page)).not.toBeChecked();
	await page.keyboard.press("Space");
	await expect(sounds(page)).toBeChecked();
	await expect.poll(() => played(page)).toEqual([click]);
	await expect(revert(page)).toHaveCount(0);
	expect(await page.evaluate(() => [window.controllerWrites, window.instanceWrites])).toEqual([undefined, undefined]);
	await closeMenu(page);
	await expect(manage(page)).toBeFocused();
	await page.reload();
	await expect(manage(page)).toBeVisible();
	expect(await page.evaluate(() => window.contexts.length)).toBe(0);
	await openMenu(page);
	await expect(sounds(page)).toBeChecked();
	await expect.poll(() => played(page)).toEqual([click]); // Opening Manage bot.
	await sounds(page).click();
	expect(await played(page)).toEqual([click]); // Muting is silent.
	await page.reload();
	await openMenu(page);
	await expect(sounds(page)).not.toBeChecked();
});

test("a mouse click on an icon and a keyboard button activation each play one click", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	await toggleSounds(page);
	const bold = page.getByRole("button", {name: "Bold content"});
	await bold.locator("svg").click();
	await bold.press("Enter");
	await expect.poll(() => played(page)).toEqual([click, click, click]);
});

test("template edits sound once per change, navigation and paste stay quiet", async ({page}) => {
	await openDashboard(page);
	await openTemplates(page);
	const area = page.getByLabel("Message template", {exact: true});
	await area.fill("ab{content}");
	await toggleSounds(page);
	await area.press("Control+Home");
	await area.press("ArrowRight");
	await area.press("x");
	await expect(area).toHaveValue("axb{content}");
	await area.press("Backspace");
	await area.press("Shift+ArrowRight");
	await area.press("Control+c");
	await area.press("ArrowRight");
	await area.press("Control+v");
	await expect(area).toHaveValue("abb{content}");
	await expect.poll(() => played(page)).toEqual([click, key, key]);
	const effects = await page.evaluate(() => window.effects);
	expect(effects.every(sound => sound.peak > 0 && sound.peak < 1)).toBe(true);
	await toggleSounds(page);
	await area.press("End");
	await area.press("!");
	await expect(area).toHaveValue("abb{content}!");
	await revert(page).click();
	expect(await played(page)).toEqual([click, key, key, click]); // Last click opens Manage bot.
	expect(await page.evaluate(() => window.contexts.map(context => context.state))).toEqual(["closed"]);
});

test("bot credentials stay silent even when the password is revealed", async ({page}) => {
	await openDashboard(page);
	await page.getByRole("button", {name: "Manage bot"}).click();
	await page.getByRole("menuitem", {name: "Rotate token"}).click();
	await toggleSounds(page);
	const token = page.getByLabel("Bot token", {exact: true});
	await token.press("x");
	await page.locator(".ant-input-password-icon").click();
	await expect(token).toHaveAttribute("type", "text");
	await token.press("y");
	await expect(token).toHaveValue("xy");
	await expect.poll(() => played(page)).toEqual([click]);
});

test("read-only templates still offer sounds and disabled controls stay quiet", async ({page}) => {
	await openDashboard(page, "controller-reader");
	await openTemplates(page);
	await openMenu(page);
	await expect(page.getByRole("menuitem")).toHaveText(["Refresh", "Invite bot"]);
	await sounds(page).click();
	await expect(sounds(page)).toBeChecked();
	await closeMenu(page);
	const bold = page.getByRole("button", {name: "Bold content"});
	await expect(bold).toBeDisabled();
	await bold.click({force: true});
	await expect.poll(() => played(page)).toEqual([click]);
});

test("leaving Chat Relay releases audio and returning restores the preference in silence", async ({page}) => {
	await openDashboard(page, "commands-sidebar");
	await toggleSounds(page);
	await openTemplates(page);
	await expect.poll(() => played(page)).toEqual([click, click]);
	await page.getByRole("link", {name: "Instances"}).click();
	await expect(manage(page)).toHaveCount(0);
	await expect.poll(() => page.evaluate(() => window.contexts.map(context => context.state))).toEqual(["closed"]);
	await page.getByRole("link", {name: "Chat Relay"}).click();
	await expect(manage(page)).toBeVisible();
	expect(await played(page)).toEqual([click, click]);
	await prefix(page).press("End");
	await prefix(page).press("Backspace");
	await expect(prefix(page)).toHaveValue("[discord");
	await expect.poll(() => played(page)).toEqual([click, click, key]);
});

test("a blocked browser preference still works for the current visit", async ({page}) => {
	await page.addInitScript(() => {
		Object.defineProperty(window, "localStorage", {
			get() { throw new DOMException("Storage denied", "SecurityError"); },
		});
	});
	await openDashboard(page);
	await toggleSounds(page);
	await openTemplates(page);
	await openMenu(page);
	await expect(sounds(page)).toBeChecked();
	await expect.poll(() => played(page)).toEqual([click, click, click]);
	await page.reload();
	await openMenu(page);
	await expect(sounds(page)).not.toBeChecked();
});

test("an unavailable audio device cannot block a draft or cancellation", async ({page}) => {
	await page.addInitScript(() => {
		window.audioAttempts = 0;
		window.AudioContext = class extends AudioContext {
			constructor() {
				window.audioAttempts += 1;
				if (window.audioAttempts === 1) { throw new DOMException("No device", "NotSupportedError"); }
				super();
			}
		};
	});
	await openDashboard(page);
	await toggleSounds(page);
	await prefix(page).press("End");
	await prefix(page).press("Backspace");
	await expect(prefix(page)).toHaveValue("[discord");
	await revert(page).click();
	await expect(prefix(page)).toHaveValue("[discord]");
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
	expect(await page.evaluate(() => window.audioAttempts)).toBe(1);
	await openMenu(page);
	await sounds(page).hover();
	await expect(page.getByRole("tooltip")).toContainText("Audio could not start");
	await sounds(page).click();
	await sounds(page).click();
	expect(await page.evaluate(() => window.audioAttempts)).toBe(2);
	await expect.poll(() => played(page)).toEqual([click]);
});

test("a browser without Web Audio shows a disabled switch and can still edit", async ({page}) => {
	await page.addInitScript(() => { window.AudioContext = undefined; });
	await openDashboard(page);
	await openMenu(page);
	await expect(sounds(page)).toBeDisabled();
	await expect(sounds(page)).not.toBeChecked();
	await closeMenu(page);
	await prefix(page).fill("[quiet]");
	await expect(revert(page)).toBeEnabled();
});

test("changes in another tab update the switch without playing a remote click", async ({page}) => {
	const other = await page.context().newPage();
	await openDashboard(page);
	await openDashboard(other);
	await openMenu(page);
	await openMenu(other);
	await sounds(other).click();
	await expect(sounds(page)).toBeChecked();
	expect(await played(page)).toEqual([]);
	await closeMenu(page);
	await openTemplates(page);
	await openMenu(page);
	await expect.poll(() => played(page)).toEqual([click, click]);
	await sounds(other).click();
	await expect(sounds(page)).not.toBeChecked();
	await closeMenu(page);
	await page.getByRole("tab", {name: "Settings"}).click();
	expect(await played(page)).toEqual([click, click]);
});

test("the review dialog plays one click for Back to editing and keeps the unsaved draft", async ({page}) => {
	await openDashboard(page);
	await prefix(page).fill("[draft]");
	await toggleSounds(page);
	await page.getByRole("button", {name: "Apply", exact: true}).click();
	await page.getByRole("button", {name: "Back to editing"}).click();
	await expect(prefix(page)).toHaveValue("[draft]");
	await expect.poll(() => played(page)).toEqual([click, click, click]);
	expect(await page.evaluate(() => window.controllerWrites)).toBeUndefined();
});

test("Manage bot fits beside the title and its Sounds row stays on screen at phone widths", async ({page}) => {
	await page.setViewportSize({width: 360, height: 740});
	await openDashboard(page);
	const heading = page.getByRole("heading", {name: "Chat Relay", exact: true});
	for (const width of [360, 320]) {
		await page.setViewportSize({width, height: 740});
		const title = await heading.boundingBox();
		const button = await manage(page).boundingBox();
		expect(button.y + button.height / 2).toBeLessThan(title.y + title.height);
		expect(title.x + title.width).toBeLessThanOrEqual(button.x);
		await expect(manage(page)).toBeInViewport({ratio: 1});
		await openMenu(page);
		await expect(page.getByText("Sounds", {exact: true})).toBeInViewport({ratio: 1});
		await expect(sounds(page)).toBeInViewport({ratio: 1});
		await closeMenu(page);
	}
});
