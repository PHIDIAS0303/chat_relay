import {describe, expect, it, vi} from "vitest";
import {LayeredTestRequest, DEFAULT_TEMPLATE} from "../../index.js";
import {MessageTemplate, validateTemplateOverride} from "../../lib/messages.js";
import {auditChange, keyOf, TEMPLATE, valuesOf, wireOf} from "../../lib/settings.js";
import {applyControllerSettings, controllerSettingsRequest} from "../../lib/settingsSave.js";
import {TEMPLATES} from "../../lib/templates.js";
import {decodeOverride, encodeOverride} from "../../lib/templateMode.js";
import {exportSettings, parseSeed, parseSettings, seedVersion} from "../../lib/transfer.js";
import {exampleMessage, sampleValues} from "../../lib/samples.js";
import {sendTestNotification} from "../../lib/testNotification.js";
import {ControllerSettingsSaveRequest} from "../../lib/settingsMessages.js";
import {controllerConfig, operator} from "../controller.js";
import {checkedUser} from "../fakes.js";
import {chatRoute, testBot} from "./testBot.js";

const field = TEMPLATES.JOIN.field;
const body = "Welcome **{user}**!";
const wrapped = encodeOverride(body, true);
const join = (text: string, layout = DEFAULT_TEMPLATE, player = "Ada") => (
	MessageTemplate.forEvent("JOIN", layout, text, {values: {player}}).render("Hub", "joined", 100)
);

describe("Use shared layout", () => {
	it("keeps plain overrides independent, never expands injected placeholders and restores inheritance", () => {
		expect(join(body)).toBe("Welcome **Ada**!");
		expect(join(wrapped)).toBe("[Hub] Welcome **Ada**!");
		expect(join(wrapped, "{user}: {content}", "{content}$&")).toBe("{user}: Welcome **{content}$&**!");
		expect(join(encodeOverride("", true))).toBe("[Hub] joined");
		expect(join(wrapped, DEFAULT_TEMPLATE, "")).toBe("[Hub] joined");
		expect(join('{"body":"{user}"}')).toBe('{"body":"Ada"}');
		expect(join("{{shared}} {content}")).toBe("{{shared}} joined");
		expect(decodeOverride(encodeOverride(wrapped, false))).toEqual({text: wrapped, wrapped: false});
	});

	it("keeps bold around the entire body without toggling off in the middle", () => {
		expect(join(wrapped, "**{content}**")).toBe("**Welcome Ada!**");
		expect(join(encodeOverride("Hello `**` {user}", true), "**{content}**", "A**b"))
			.toBe("**Hello `**` A\\*\\*b**");
	});

	it("wraps chat after splitting the sender and uses the shared fallback for old lines", () => {
		const format = MessageTemplate.forEvent("CHAT", DEFAULT_TEMPLATE,
			encodeOverride("{user} > {content}", true), {});
		expect(format.renderChat("Hub", "**`Ada`**: {user}", 0)).toBe("[Hub] Ada > {user}");
		expect(format.renderChat("Hub", "legacy", 0)).toBe("[Hub] legacy");
	});

	it("counts the host once whether named in the body or the layout", () => {
		for (const [layout, text] of [["{host_name} {content}", "{content}"], ["{content}", "{host_name} {content}"]]) {
			const format = MessageTemplate.forEvent("HOST", layout, encodeOverride(text, true), {});
			expect(format.hostNotice("Solar", "connect", 0)).toBe("Solar **HOST CONNECTED**");
		}
	});

	it.each(["DEATH", "RESEARCH", "ROCKET", "ACHIEVEMENT", "TRANSFER", "RECONNECT"] as const)(
		"renders every advertised %s field and falls back if missing", kind => {
			const fields = TEMPLATES[kind].placeholders.map(name => `{${name}}`).join(" ");
			const own = encodeOverride(fields, true);
			const format = MessageTemplate.forEvent(kind, DEFAULT_TEMPLATE, own, {values: sampleValues(kind)});
			const preview = exampleMessage(kind, "Hub", format, 0);
			expect(preview).toMatch(/^\[Hub\] [^{}]+$/);
			expect(MessageTemplate.forEvent(kind, DEFAULT_TEMPLATE, own, {}).render("Hub", "old", 0)).toBe("[Hub] old");
		},
	);

	it("round trips a 200 character wrapped template through ctl, JSON and real controller staging", () => {
		const long = body.padEnd(200, "!");
		const value = encodeOverride(long, true);
		const config = controllerConfig();
		expect(validateTemplateOverride(value, "JOIN").problem).toBeUndefined();
		expect(validateTemplateOverride(encodeOverride(`${long}!`, true), "JOIN").problem).toMatch(/200/);
		const save = controllerSettingsRequest({[field]: value},
			(_, key) => (key === TEMPLATE ? DEFAULT_TEMPLATE : null))!;
		applyControllerSettings(config, save);
		const controller = exportSettings(null, config.toJSON());
		const version = seedVersion(controller);
		expect(version).toBe(2);
		const edits = parseSeed(JSON.parse(JSON.stringify({version, controller})), []);
		expect(wireOf(edits.find(e => e.field === field)!)).toBe(value);
		const set = (raw: string) => config.set(field, wireOf(parseSettings(null, {[field]: raw}, true)[0]));
		set("clear");
		expect(config.get(field)).toBeNull();
		set(long);
		expect(config.get(field)).toBe(long);
		expect(seedVersion(exportSettings(null, config.toJSON()))).toBe(1);
		set(`body:${long}`);
		expect(config.get(field)).toBe(value);
	});

	it("logs the wording and its layout choice, so a changed message can be traced", () => {
		const change = (curr: string, prev: string | null) => (
			JSON.parse(auditChange("Controller", field, curr, prev)!)
		);
		expect(change(wrapped, null)).toMatchObject({before: "Default", after: `Shared layout · ${body}`});
		expect(change(body, wrapped)).toMatchObject({after: `Full message · ${body}`});
	});

	it("requires controller read and write access and rejects stale layout or text before any writes", () => {
		const reviewed = new Map(valuesOf(null, controllerConfig().toJSON()));
		const request = controllerSettingsRequest({[field]: wrapped, "chat_relay.detect_transfers": "false"},
			(owner, key) => reviewed.get(keyOf(owner, key)) ?? null)!;
		for (const permission of ["get_config", "update_config"]) {
			const user = operator("limited", [`core.controller.${permission}`]);
			expect(() => ControllerSettingsSaveRequest.permission(checkedUser(user))).toThrow();
		}
		for (const changed of [{[TEMPLATE]: "{content}"}, {[field]: body}]) {
			const config = controllerConfig(changed);
			expect(() => applyControllerSettings(config, request)).toThrow(/Changed since/);
			expect(config.get("chat_relay.detect_transfers")).toBe(true);
		}
	});

	it("sends the preview with both layers, refusing invalid layouts before Discord access", async () => {
		const channel = "123456789012345678";
		const server = "111111111111111111";
		const bot = testBot(server);
		const request = new LayeredTestRequest("JOIN", 1, channel, null, server, body, false, true, DEFAULT_TEMPLATE);
		const send = () => sendTestNotification(bot, LayeredTestRequest.fromJSON(
			JSON.parse(JSON.stringify(request)),
		), "Hub", chatRoute(channel, server), vi.fn());
		await send();
		expect(bot.send).toHaveBeenCalledExactlyOnceWith(channel, "[Hub] Welcome **Ada**! -test");
		request.layout = "missing content";
		await expect(send()).rejects.toThrow(/layout/);
		expect(bot.checkChannel).toHaveBeenCalledTimes(1);
	});
});
