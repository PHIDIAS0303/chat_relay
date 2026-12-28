import {describe, expect, it, vi} from "vitest";
import {TestNotificationRequest, NOTICES, MAINTENANCE_FIELDS, MAX_TEMPLATE_LENGTH, type TestKind} from "../../index.js";
import {parseMarkup} from "../../lib/markup.js";
import {exampleMessage, previewEvents, sampleRoute} from "../../lib/samples.js";
import {MessageTemplate} from "../../lib/messages.js";
import {sendTestNotification} from "../../lib/testNotification.js";

const chat = "111111111111111111";
const maintenance = "222222222222222222";
const server = "333333333333333333";
const template = "[{instance_name}] {content} {datetime:T} {utctime:T}";
const request = (target: string | null) => new TestNotificationRequest("AUTOSAVE", 1, chat, target, server, template);
const saved = (separate: boolean) => {
	const config: Record<string, unknown> = {
		"chat_relay.default_channel_id": chat,
		"chat_relay.default_maintenance_channel_id": maintenance,
		"chat_relay.separate_maintenance_channel": separate,
		[MAINTENANCE_FIELDS.AUTOSAVE]: true,
	};
	return (field: string) => config[field];
};
const live = (separate: boolean) => () => sampleRoute("AUTOSAVE", saved(separate));
function botWith(secondServer = server) {
	return {
		checkChannel: vi.fn(async (id: unknown) => ({
			verdict: "ok" as const, brief: null, label: null, problems: [],
			place: {
				guildId: id === chat ? server : secondServer, guildIcon: null, guildName: "Demo", channelName: "test",
			},
		})),
		send: vi.fn(async () => ({sent: 1})),
	};
}

describe("Dashboard test notifications", () => {
	it("allows a saved maintenance channel with only a default server", async () => {
		const bot = botWith();
		const test = new TestNotificationRequest("AUTOSAVE", 1, null, maintenance, server, template);
		const route = () => sampleRoute("AUTOSAVE", field => {
			if (field === "chat_relay.default_channel_id") { return null; }
			if (field === "chat_relay.default_server_id") { return server; }
			return saved(true)(field);
		});
		await sendTestNotification(bot, test, "Dev One", route, vi.fn());
		expect(bot.checkChannel).toHaveBeenCalledExactlyOnceWith(maintenance);
		expect(bot.send).toHaveBeenCalledExactlyOnceWith(maintenance, expect.stringContaining("-test"));
	});

	it("checks both channels before sending and refuses a stale second destination", async () => {
		const test = new TestNotificationRequest("AUTOSAVE", 1, chat, maintenance, server, template, true);
		const route = () => sampleRoute("AUTOSAVE", field => (
			field === NOTICES.AUTOSAVE.bothField ? true : saved(true)(field)
		));
		const bot = botWith();
		await sendTestNotification(bot, test, "Dev One", route, vi.fn());
		expect(bot.send.mock.calls).toEqual([[chat, expect.any(String)], [maintenance, expect.any(String)]]);
		const wrong = botWith("444444444444444444");
		await expect(sendTestNotification(wrong, test, "Dev One", route, vi.fn())).rejects.toThrow(/permissions/);
		expect(wrong.send).not.toHaveBeenCalled();
		const changed = botWith();
		const stale = () => (changed.send.mock.calls.length ? live(true)() : route());
		await expect(sendTestNotification(changed, test, "Dev One", stale, vi.fn())).rejects.toThrow(/changed/);
		expect(changed.send).toHaveBeenCalledExactlyOnceWith(chat, expect.any(String));
	});

	it("uses the selected instance’s host when testing a shared template", async () => {
		const bot = botWith();
		const test = request(null);
		test.template = "[{host_name}] {instance_name} {content}";
		await sendTestNotification(bot, test, "Dev One", live(false), vi.fn(), undefined, "East");
		expect(bot.send).toHaveBeenCalledWith(chat, "[East] Dev One Autosave complete · `_autosave2.zip` -test");
	});

	it("uses explicit online counts for arrivals, departures and kicks", () => {
		const format = MessageTemplate.parse("{content}");
		expect(exampleMessage("JOIN", undefined, format, 0)).toContain("joined the game · 3 online");
		expect(exampleMessage("LEAVE", undefined, format, 0)).toContain("left the game · 2 online");
		expect(exampleMessage("KICK", undefined, format, 0)).toContain("Reason: Spamming · 2 online");
	});

	it("keeps the same research text with or without artwork", async () => {
		const bot = botWith();
		const test = TestNotificationRequest.fromJSON({
			...request(null), kind: "RESEARCH", template: "{content}",
		});
		const line = "Mining productivity at level 6 has been researched -test";
		await sendTestNotification(bot, test, "Dev One", live(false), vi.fn(), async () => "tile");
		await sendTestNotification(bot, test, "Dev One", live(false), vi.fn(), async () => undefined);
		expect(bot.send.mock.calls).toEqual([[chat, line, {researchIcon: "tile"}], [chat, line]]);
	});

	it("attaches the preview artwork to an achievement test and rechecks the route after lookup", async () => {
		const bot = botWith();
		const test = request(null);
		test.kind = "ACHIEVEMENT";
		const icon = "iVBORw0KGgo=";
		await sendTestNotification(bot, test, "Dev One", live(false), vi.fn(), async () => icon);
		expect(bot.send).toHaveBeenCalledWith(chat, expect.any(String), expect.objectContaining({icon}));
		let valid = true;
		const route = () => (valid ? live(false)() : null);
		await expect(sendTestNotification(bot, test, "Dev One", route, vi.fn(), async () => {
			valid = false;
			return icon;
		})).rejects.toThrow(/saved route/);
		expect(bot.send).toHaveBeenCalledTimes(1);
	});

	it("delivers the same bold autosave as the preview with only the test suffix added", async () => {
		const bot = botWith();
		const test = request(maintenance);
		test.template = "**{content}**";
		await sendTestNotification(bot, test, "Dev One", live(true), vi.fn());
		expect(bot.send).toHaveBeenCalledExactlyOnceWith(maintenance, "**Autosave complete · `_autosave2.zip`** -test");
	});

	it("rejects a template without content before checking or posting to Discord", async () => {
		const bot = botWith();
		const test = request(null);
		test.template = "{instance_name}";
		await expect(sendTestNotification(bot, test, "Dev One", live(false), vi.fn())).rejects.toThrow(/\{content\}/);
		expect(bot.checkChannel).not.toHaveBeenCalled();
		expect(bot.send).not.toHaveBeenCalled();
	});

	it.each(previewEvents)("keeps one bold span around $label content", ({value}) => {
		const bold = MessageTemplate.parse("**{content}**");
		const example = exampleMessage(value, undefined, bold, 0);
		expect(example).not.toContain("****");
		const nodes = parseMarkup(example);
		expect(nodes).toEqual([{style: "bold", children: expect.any(Array)}]);
		expect(JSON.stringify(nodes)).not.toContain("**");
	});

	it("sends a multiline autosave as one post with a single suffix", async () => {
		const bot = botWith();
		const test = request(maintenance);
		test.template = "[{instance_name}]\r\n{content}\r\n";
		await sendTestNotification(bot, test, "Dev One", live(true), vi.fn());
		expect(bot.send).toHaveBeenCalledExactlyOnceWith(maintenance,
			"[Dev One]\nAutosave complete · `_autosave2.zip` -test");
	});
	it("still enforces the template length limit before calling Discord", async () => {
		const bot = botWith();
		const test = request(null);
		test.template = `${"x".repeat(MAX_TEMPLATE_LENGTH)}\n{content}`;
		await expect(sendTestNotification(bot, test, "Dev One", live(false), vi.fn())).rejects.toThrow(/characters/);
		expect(bot.checkChannel).not.toHaveBeenCalled();
		expect(bot.send).not.toHaveBeenCalled();
	});
	it.each(Object.keys(MAINTENANCE_FIELDS) as TestKind[])("marks %s only on delivery", async kind => {
		const bot = botWith();
		const text = "[{instance_name}] {content}";
		const preview = exampleMessage(kind, "Test map", MessageTemplate.parse(text), 0);
		expect(preview).not.toMatch(/-test|\[TEST\]|null|undefined/);
		const test = new TestNotificationRequest(kind, kind === "HOST" ? null : 1, chat, null, server, text);
		await sendTestNotification(bot, test, "Test map", () => sampleRoute(kind, saved(false)), vi.fn());
		const card = kind === "ACHIEVEMENT" ? [{title: "Getting on track", description: "Build a locomotive."}] : [];
		expect(bot.send).toHaveBeenCalledExactlyOnceWith(chat, `${preview} -test`, ...card);
	});
	it.each([["HOST", "Example host", "HOST CONNECTED"], ["INSTANCE", "Dev One", "INSTANCE STARTED"]] as const)(
		"applies a custom template once to the %s sample", (kind, name, status) => {
			const custom = "{utctime:T} - **{instance_name}** · {content}";
			expect(exampleMessage(kind, "Dev One", MessageTemplate.parse(custom), 0))
				.toBe(`00:00:00 - **${name}** · **${status}**`);
		},
	);
	it("uses the same instant for the reader and UTC clocks", () => {
		const line = exampleMessage("AUTOSAVE", "Test map", MessageTemplate.parse(template), 0);
		expect(line).toContain("_autosave2.zip");
		expect(line).toContain("<t:0:T> 00:00:00");
	});
	it("follows each event's saved chat or maintenance route and honors instance opt-outs", () => {
		const instance = {id: 1, name: "Dev One", running: true, channel: null};
		expect(sampleRoute("JOIN", saved(true), instance)).toEqual({chat, maintenance: null});
		expect(sampleRoute("AUTOSAVE", saved(true), instance)).toEqual({chat, maintenance});
		const custom = "555555555555555555";
		expect(sampleRoute("AUTOSAVE", saved(true), {...instance, maintenance: custom}))
			.toEqual({chat, maintenance: custom});
		expect(sampleRoute("AUTOSAVE", saved(true), {...instance, channel: "off"})).toBeNull();
		expect(sampleRoute("AUTOSAVE", saved(true), {...instance, maintenance: chat})).toBeNull();
	});
	it("blocks arbitrary overrides and missing or stale routes even after verification starts", async () => {
		const bot = botWith();
		const override = request(maintenance);
		await expect(sendTestNotification(bot, override, "Dev One", live(false), vi.fn()))
			.rejects.toThrow(/saved route/);
		await expect(sendTestNotification(bot, request(null), "Dev One", live(true), vi.fn()))
			.rejects.toThrow(/saved route/);
		await expect(sendTestNotification(bot, request(null), "Dev One", () => null, vi.fn()))
			.rejects.toThrow(/saved route/);
		expect(bot.checkChannel).not.toHaveBeenCalled();
		const changed = vi.fn(live(false)).mockImplementationOnce(live(true));
		await expect(sendTestNotification(bot, override, "Dev One", changed, vi.fn())).rejects.toThrow(/saved route/);
		expect(bot.checkChannel).toHaveBeenCalledTimes(2);
		expect(bot.send).not.toHaveBeenCalled();
	});
	it.each([maintenance, null])("sends one sample with the selected destination %s", async target => {
		const bot = botWith();
		const test = TestNotificationRequest.fromJSON(request(target));
		await sendTestNotification(bot, test, "Dev One", live(Boolean(target)), vi.fn());
		expect(bot.send).toHaveBeenCalledExactlyOnceWith(target ?? chat, expect.stringContaining("[Dev One]"));
	});
	it.each([chat, "", "off", "bogus", ` ${chat}`])("rejects invalid maintenance %s", async target => {
		const bot = botWith();
		await expect(sendTestNotification(bot, request(target), "Dev One", live(true), vi.fn()))
			.rejects.toThrow(/valid destination/);
		expect(bot.send).not.toHaveBeenCalled();
	});
	it("never falls back to chat for a mismatched maintenance server", async () => {
		const bot = botWith("444444444444444444");
		await expect(sendTestNotification(bot, request(maintenance), "Dev One", live(true), vi.fn()))
			.rejects.toThrow(/server/);
		expect(bot.send).not.toHaveBeenCalled();
	});
	it("blocks host tests using an instance and reports failed delivery", async () => {
		const bot = botWith();
		const test = request(null);
		test.kind = "HOST";
		await expect(sendTestNotification(bot, test, "Dev One", live(false), vi.fn())).rejects.toThrow(/Default/);
		test.instanceId = null;
		bot.send.mockResolvedValue({sent: 0});
		await expect(sendTestNotification(bot, test, "Dev One", live(false), vi.fn()))
			.rejects.toThrow(/did not confirm/);
	});
});
