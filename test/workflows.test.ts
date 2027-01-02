import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {describe, expect} from "vitest";
import {PluginTemplatesRequest} from "../lib/notices.js";
import {PLUGIN_NOTIFICATIONS} from "../lib/pluginSettings.js";
import {PLUGIN_TEMPLATES, pluginSchema, storedTemplates} from "../lib/pluginTemplates.js";
import {keyOf, valuesOf, type Owner} from "../lib/settings.js";
import {controllerSettingsRequest} from "../lib/settingsSave.js";
import {decodeOverride, encodeOverride} from "../lib/templateMode.js";
import type {startController} from "./controller.js";
import {CHAT, it} from "./controllerFixtures.js";
import {runCtl} from "./ctlHost.js";
import {demoPlugin} from "./demoPlugin.js";

// Each test follows one admin through several features of the real controller, up to what Discord receives. The small
// tests say what broke. These say that the parts fit together, also after a restart.

const LAYOUT = {"chat_relay.message_template": "[{instance_name}] {content}"};
const FOUND = {template: "Found {what}", example: {what: "ore"}};

/** The Templates tab of an admin, for the event of the demo plugin. It reads and saves as the page does. */
function templatesTab({controller, call}: Awaited<ReturnType<typeof startController>>) {
	const saved = (owner: Owner, field: string) => (
		new Map(valuesOf(owner, controller.config.toRemote("control"))).get(keyOf(owner, field)) ?? null
	);
	return {
		/** The admin's own wording. Empty while the plugin's default is used. */
		wording() {
			const rows = storedTemplates(saved(null, PLUGIN_TEMPLATES));
			return decodeOverride(rows["demo.found"]?.override ?? null).text;
		},
		/** Save another wording, or none. An event that is off can be turned on along with it. */
		async save(text: string, turnOn = false) {
			const {events: [event]} = await call(new PluginTemplatesRequest());
			const row = {schema: pluginSchema(event.fields), override: encodeOverride(text, true)};
			await call(controllerSettingsRequest({
				[PLUGIN_TEMPLATES]: text && JSON.stringify({[event.key]: row}),
				...turnOn && {[PLUGIN_NOTIFICATIONS]: {[event.key]: {enabled: true, maintenance: false}}},
			}, saved)!);
		},
	};
}

describe("An admin gives a plugin event another wording", () => {
	it("and creates, reads, changes and deletes it, with a restart after each step", async ({start, discord}) => {
		const plugin = demoPlugin({...FOUND, defaults: {enabled: true}});
		let cluster = await start(LAYOUT, {others: plugin.others});
		const restart = async () => { cluster = await cluster.restart(); };
		const wording = () => templatesTab(cluster).wording();
		const shown = async () => {
			plugin.send(cluster.records[0], {what: "uranium"});
			await cluster.delivered();
			return discord.messages.splice(0);
		};
		const line = (text: string) => [{channel: CHAT, text: `[Instance 1] ${text}`}];

		expect(wording()).toBe("");
		expect(await shown()).toEqual(line("Found uranium"));

		await templatesTab(cluster).save("Look, {what}!");
		expect(await shown()).toEqual(line("Look, uranium!"));
		await restart();
		expect(wording()).toBe("Look, {what}!");
		expect(await shown()).toEqual(line("Look, uranium!"));

		await templatesTab(cluster).save("Dig up {what}");
		expect(await shown()).toEqual(line("Dig up uranium"));
		await restart();
		expect(wording()).toBe("Dig up {what}");
		expect(await shown()).toEqual(line("Dig up uranium"));

		await templatesTab(cluster).save("");
		expect(await shown()).toEqual(line("Found uranium"));
		await restart();
		expect(wording()).toBe("");
		expect(await shown()).toEqual(line("Found uranium"));
	});
});

describe("An admin sets up a plugin event and moves the settings to another cluster", () => {
	it("where Discord shows the event in the same words, also after a restart", async ({start, discord, directory}) => {
		// The plugin offers its event, which is off until an admin turns it on.
		const plugin = demoPlugin(FOUND);
		const found = async (cluster: Awaited<ReturnType<typeof start>>) => {
			plugin.send(cluster.records[0], {what: "@everyone's ore"});
			await cluster.delivered();
			return discord.messages.splice(0);
		};
		// The names in a message are text for Discord, so nobody is notified.
		const shown = [{channel: CHAT, text: "[Instance 1] Look, @\u200beveryone's ore!"}];
		const first = await start({...LAYOUT, "chat_relay.discord_bot_token": "secret-one"}, {others: plugin.others});
		expect(await found(first)).toEqual([]);

		// The admin turns it on in other words, which Discord shows at once, and exports the settings.
		await templatesTab(first).save("Look, {what}!", true);
		expect(await found(first)).toEqual(shown);
		const file = join(directory, "settings.json");
		await runCtl(first.controller.config, "export", {file});
		expect(await readFile(file, "utf8")).not.toContain("secret-one");
		await first.stop();

		// A new cluster has the same plugin and a bot, and no other settings.
		const second = await start({
			"chat_relay.discord_bot_token": "secret-two", "chat_relay.default_channel_id": null,
		}, {others: plugin.others});
		expect(await found(second)).toEqual([]);
		await runCtl(second.controller.config, "import", {file});
		expect(await found(second)).toEqual(shown);
		expect(await found(await second.restart())).toEqual(shown);
		const posts = discord.requests.filter(({method}) => method === "POST");
		expect(posts.at(-1)).toMatchObject({token: "secret-two", body: {allowed_mentions: {parse: []}}});
	});
});
