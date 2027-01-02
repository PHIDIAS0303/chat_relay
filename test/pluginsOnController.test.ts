import {describe, expect, vi} from "vitest";
import {ChatEvent} from "../index.js";
import {AtlasShareRequest} from "../lib/pings.js";
import {fromInstance} from "./controller.js";
import {CHAT, OTHER} from "./controllerFixtures.js";
import {it} from "./demoPlugin.js";

/* What an admin sees of another plugin and of the Atlas share, through the real controller. */

describe("An event that its plugin turned on for the maintenance channel alone", () => {
	const event = {defaults: {enabled: true, channel: "maintenance"}};

	it("posts nothing while there is one channel, and starts once maintenance has its own", async ({startWithDemo}) => {
		const {controller, found} = await startWithDemo({
			event, settings: {"chat_relay.default_maintenance_channel_id": OTHER},
		});
		expect(await found()).toEqual([]);
		controller.config.set("chat_relay.separate_maintenance_channel", true);
		expect(await found()).toEqual([{channel: OTHER, text: "Found it"}]);
	});
});

it("keeps the name of an instance on one line in what the relay posts and logs", async ({startWithDemo}) => {
	const {found, logger, controller} = await startWithDemo({
		instances: [{id: 1, settings: {"instance.name": "Nauvis\n# Big"}}],
		settings: {"chat_relay.message_template": "[{instance_name}] {content}"},
		event: {defaults: {enabled: true}},
	});
	expect(controller.instances.get(1)!.config.get("instance.name")).toContain("\n");
	expect(await found()).toEqual([{channel: CHAT, text: "[Nauvis # Big] Found it"}]);
	const levels = [logger.verbose, logger.info, logger.warn];
	const named = () => levels.flatMap(({mock}) => mock.calls).map(([line]) => String(line))
		.filter(line => line.includes("# Big"));
	// The channels are checked in the background, before or after this point.
	const checked = Promise.withResolvers<void>();
	for (const level of levels) {
		level.mockImplementation((line: unknown) => { if (String(line).includes("# Big")) { checked.resolve(); } });
	}
	if (!named().length) { await checked.promise; }
	expect(named()).toEqual([expect.stringContaining("Used by Nauvis # Big")]);
});

describe("A server variable that a plugin offers", () => {
	it("appears in a chat message with the value of the server that it came from", async ({startWithDemo, discord}) => {
		const nickname = ({id}: {id: number}) => `Server ${id}`;
		const {call} = await startWithDemo({
			offer: {serverVariables: {nickname}}, instances: [{id: 1}, {id: 2}],
			settings: {"chat_relay.message_template": "[{demo.nickname}] {content}"},
		});
		for (const id of [1, 2]) {
			await call(new ChatEvent("Nauvis", new Date().toISOString(), "Ada: hello", "CHAT"), fromInstance(id));
		}
		expect(discord.messages).toEqual([
			{channel: CHAT, text: "[Server 1] Ada: hello"}, {channel: CHAT, text: "[Server 2] Ada: hello"},
		]);
	});
});

describe("Wording that an admin saved for a plugin event", () => {
	const wording = (override: string) => JSON.stringify({"demo.found": {schema: "", override}});

	it("is used after the controller starts, right after an edit, and no longer once it is cleared", async ({
		startWithDemo,
	}) => {
		const {controller, found} = await startWithDemo({
			event: {defaults: {enabled: true}}, settings: {"chat_relay.plugin_templates": wording("Saved wording")},
		});
		expect(await found()).toEqual([{channel: CHAT, text: "Saved wording"}]);
		controller.config.set("chat_relay.plugin_templates", wording("Edited wording"));
		expect(await found()).toEqual([{channel: CHAT, text: "Edited wording"}]);
		controller.config.set("chat_relay.plugin_templates", null);
		expect(await found()).toEqual([{channel: CHAT, text: "Found it"}]);
	});
});

describe("The status of the Atlas share", () => {
	it.for([
		["a server with its own channel", OTHER, OTHER, true],
		["a server with its own channel, for a share of the default one", OTHER, CHAT, false],
		["a server that uses the default channel", null, CHAT, true],
		["a server without a channel", "off", CHAT, false],
	] as const)("is right for %s", async ([_server, own, shared, configured], {startWithDemo}) => {
		vi.stubEnv("CHAT_RELAY_ATLAS_URL", "https://atlas.invalid/v1/ping");
		vi.stubEnv("CHAT_RELAY_ATLAS_TOKEN", "test");
		vi.stubEnv("CHAT_RELAY_ATLAS_SHARE", "coop");
		vi.stubEnv("CHAT_RELAY_ATLAS_WORLD", "test-world");
		vi.stubEnv("CHAT_RELAY_ATLAS_INSTANCE", "1");
		vi.stubEnv("CHAT_RELAY_ATLAS_CHANNEL", shared);
		const {call} = await startWithDemo({instances: [{id: 1, settings: {"chat_relay.channel_id": own}}]});
		expect(await call(new AtlasShareRequest())).toBe(configured);
	});
});
