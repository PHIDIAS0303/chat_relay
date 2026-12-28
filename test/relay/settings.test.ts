import {describe, expect, it} from "vitest";
import {fakeClock, settle, setup} from "./setup.js";

fakeClock();

describe("Relay: what is wrong with the settings", () => {
	it("names a template without {content} and an invite that is no link, each once", async () => {
		const {relay, logged} = setup(undefined, {template: "[{instance_name}]", invite: "not a link"});

		await relay.start();
		relay.settingsChanged();

		const warnings = logged("warn");
		expect(warnings.filter(text => text.includes("chat_relay.message_template"))).toHaveLength(1);
		expect(warnings.filter(text => text.includes("chat_relay.discord_invite"))).toHaveLength(1);
	});

	it("reports invalid overrides in player chat then notice order without exposing the drafts", async () => {
		const {relay, logged} = setup(undefined, {
			templates: {CHAT: "invalid", HOST: "invalid", JOIN: "invalid"},
		});
		await relay.start();
		relay.settingsChanged();
		expect(logged("warn").filter(text => text.includes("template"))).toEqual([
			"[Chat Relay] Invalid chat_relay.player_chat_template. Using the message template.",
			"[Chat Relay] Invalid chat_relay.template_player_joins. Using the message template.",
			"[Chat Relay] Invalid chat_relay.template_host_connections. Using the message template.",
		]);
	});

	it("accepts a join template with only the player and rejects a foreign variable on death", async () => {
		const {relay, logged} = setup(undefined, {templates: {JOIN: "Welcome {user}!", DEATH: "{online} died"}});
		await relay.start();
		expect(logged("warn").filter(text => text.includes("template"))).toEqual([
			"[Chat Relay] Invalid chat_relay.template_player_deaths. Using the message template.",
		]);
	});

	it("identifies an invalid notification template once without logging its contents", async () => {
		const {relay, logged} = setup(undefined, {templates: {JOIN: "private draft", HOST: null}});
		await relay.start();
		relay.settingsChanged();
		const warnings = logged("warn").filter(text => text.includes("chat_relay.template_"));
		expect(warnings).toEqual([
			"[Chat Relay] Invalid chat_relay.template_player_joins. Using the message template.",
		]);
	});

	it("names what Discord says is wrong with a channel", async () => {
		const {bot, relay, logged} = setup();
		bot.access = {label: "#chat in Factory", problems: ["the bot may not send messages there"]};

		await relay.start();
		await settle();

		expect(logged("warn").some(text => text.includes("the bot may not send messages there"))).toBe(true);
	});
});
