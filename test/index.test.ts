import {describe, expect, it} from "vitest";

import {
	BotStatus, ChannelListResult, ListChannelsRequest, ListServersRequest, ServerListResult, botAvatarUrl, botView,
	plugin, type BotState,
} from "../index.js";

const status = (state: BotState) => new BotStatus(state, state === "connected" ? "Relay" : null, null);

describe("botView", () => {
	it("shows nothing before the controller has said how the bot stands", () => {
		expect(botView({answered: false, bot: null, replacing: false})).toBe("nothing");
	});

	it("shows the field alone to an account that may not ask", () => {
		expect(botView({answered: true, bot: null, replacing: false})).toBe("field");
	});

	it("shows the bot while it is connected, and not the field", () => {
		expect(botView({answered: true, bot: status("connected"), replacing: false})).toBe("bot");
	});

	it("shows that the bot is connecting, and not the field", () => {
		expect(botView({answered: true, bot: status("connecting"), replacing: false})).toBe("connecting");
	});

	it.each(["no_token", "refused", "unreachable"] as const)("shows the field when the bot is %s", (state) => {
		expect(botView({answered: true, bot: status(state), replacing: false})).toBe("field");
	});

	const working = ["connected", "connecting"] as const;
	it.each(working)("shows the field while a new token is entered for a %s bot", (state) => {
		expect(botView({answered: true, bot: status(state), replacing: true})).toBe("field");
	});

	it("shows that nothing is known when the question failed, and not the field", () => {
		expect(botView({answered: true, bot: null, replacing: false, failed: true})).toBe("unknown");
	});

	it("shows the field for a token that is entered after the question failed", () => {
		expect(botView({answered: true, bot: null, replacing: true, failed: true})).toBe("field");
	});

	it("keeps the field of a token that is typed before the controller has answered", () => {
		expect(botView({answered: false, bot: null, replacing: true})).toBe("field");
	});
});

describe("BotStatus", () => {
	it("exchanges status without depending on the controller clock", () => {
		const sent = JSON.parse(JSON.stringify(new BotStatus("connecting", null, null)));
		expect(BotStatus.fromJSON(sent)).toEqual(sent);
		expect(sent).toEqual({
			state: "connecting", name: null, readsMessages: null, userId: null, avatar: null, inbound: "off",
		});
	});

	it("is the same after it was sent", () => {
		const bot = new BotStatus("connected", "Relay", true, "445403843602153475", "a_1f2e3d", "down");
		expect(Object.keys(bot).sort()).toEqual(Object.keys(BotStatus.jsonSchema.properties).sort());
		expect(BotStatus.fromJSON(JSON.parse(JSON.stringify(bot)))).toEqual(bot);
	});
});

describe("botAvatarUrl", () => {
	it("is the picture of the bot on Discord's CDN", () => {
		const bot = new BotStatus("connected", "Relay", true, "445403843602153475", "a_1f2e3d");
		expect(botAvatarUrl(bot)).toBe("https://cdn.discordapp.com/avatars/445403843602153475/a_1f2e3d.png?size=64");
	});

	it.each([
		["no bot", null],
		["a bot without a picture", new BotStatus("connected", "Relay", true, "445403843602153475", null)],
		["a bot without an ID", new BotStatus("connected", "Relay", true, null, "1f2e3d")],
		["an ID that is not a number", new BotStatus("connected", "Relay", true, "../445", "1f2e3d")],
		["a hash that is not one", new BotStatus("connected", "Relay", true, "445403843602153475", "x/../y")],
	])("is nothing for %s", (_, bot) => {
		expect(botAvatarUrl(bot)).toBeUndefined();
	});
});

describe("the server and channel lists", () => {
	it("are sent and read back as they are", () => {
		const servers = new ServerListResult(true, [{id: "1", name: "Alpha", icon: null}]);
		const channels = new ChannelListResult(true, [{id: "2", name: "chat", category: "Games"}]);

		expect(ServerListResult.fromJSON(JSON.parse(JSON.stringify(servers)))).toEqual(servers);
		expect(ChannelListResult.fromJSON(JSON.parse(JSON.stringify(channels)))).toEqual(channels);
		expect(ListChannelsRequest.fromJSON({server: "1"})).toEqual(new ListChannelsRequest("1"));
	});

	it("are asked for with messages the plugin declares", () => {
		expect(plugin.messages).toContain(ListServersRequest);
		expect(plugin.messages).toContain(ListChannelsRequest);
	});
});

describe("the invite", () => {
	it("is one setting of the controller, and none of an instance", () => {
		expect(plugin.controllerConfigFields).toHaveProperty(["chat_relay.discord_invite"]);
		expect(plugin.instanceConfigFields).not.toHaveProperty(["chat_relay.discord_invite"]);
		expect(plugin.controllerConfigFields).not.toHaveProperty(["chat_relay.invites_enabled"]);
	});
});

describe("the config fields", () => {
	// Clusterio refuses to build a config with a field that is neither: the controller does not start.
	it.each([
		...Object.entries(plugin.controllerConfigFields ?? {}),
		...Object.entries(plugin.instanceConfigFields ?? {}),
	])("%s is optional or has an initial value", (_name, field) => {
		expect(field.optional === true || field.initialValue !== undefined).toBe(true);
	});

	it("has no bot token until one is stored", () => {
		const token = plugin.controllerConfigFields?.["chat_relay.discord_bot_token"];

		expect(token?.optional).toBe(true);
		expect(token?.initialValue).toBeUndefined();
	});
});
