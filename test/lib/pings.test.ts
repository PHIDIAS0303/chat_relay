import {describe, expect, it} from "vitest";
import {ChatEvent, plugin, sanitiseForFactorio} from "../../index.js";
import {MessageTemplate} from "../../lib/messages.js";
import {actionLine} from "../../lib/outbound.js";
import {discordContent} from "../../lib/pings.js";
import {exampleMessage} from "../../lib/samples.js";
import {auditChange, PING_COORDINATES} from "../../lib/settings.js";
import {exportSettings, parseSeed, parseSettings} from "../../lib/transfer.js";

const ada = "**`Ada`**: ";
function chat(text: string, action = "CHAT") {
	return actionLine(action, `Ada: ${text}`, new Set())!;
}

describe("Factorio GPS in outbound Discord chat", () => {
	it.each(["CHAT", "SHOUT"])("formats multiple locations inline in %s without guessing a surface", action => {
		const line = chat("Go [gps=-23.5,18,nauvis], then [gps=1,2]!", action);
		expect(discordContent(line, true)).toBe(`${ada}Go 📍 Nauvis (-23.5, 18), then 📍 (1, 2)!`);
		expect(discordContent(line, false)).toBe(`${ada}Go \\[gps=-23.5,18,nauvis\\], then \\[gps=1,2\\]!`);
	});

	it.each([
		["[gps=-0.00,+18.250,gleba]", "📍 Gleba (0, +18.250)"],
		["[gps= .5, -0.25, 海上 Base 2 ]", "📍 海上 Base 2 (.5, -0.25)"],
		["[gps=4,2,mod_base]", "📍 mod\\_base (4, 2)"],
		["[gps=0,0,**hub** <@123>]", "📍 \\*\\*hub\\*\\* \\<@123\\> (0, 0)"],
		["[gps=1,2][gps=3,4,gleba]!", "📍 (1, 2) 📍 Gleba (3, 4)!"],
		["[[[gps=1,2]", "\\[\\[📍 (1, 2)"],
		["[gps=1,2][gps=oops][gps=3,4]", "📍 (1, 2)\\[gps=oops\\]📍 (3, 4)"],
	])("keeps precision and escaped names for %s", (input, expected) => {
		expect(discordContent(chat(input), true)).toBe(ada + expected);
	});

	it.each([
		"[[gps=1,2]", "[[gps=3,4,nauvis]]",
		"[gps=,]", "[gps=1,]", "[gps=1,2, ]", "[gps=1,2,3,4]", "[gps=1e5,2]", "[gps=NaN,3]",
		"[gps=1]", "[gps=.,2]", "[gps=--2,3]", "[gps=-99999999999,2]", "[gps=1,2", "[item=iron-plate]",
	])("leaves %s as typed without hiding a subsequent valid ping", input => {
		const original = chat(input);
		expect(discordContent(original, true)).toBe(original.message);
		expect(discordContent(chat(`${input} [gps=4,5]`), true)).toBe(`${original.message} 📍 (4, 5)`);
	});

	it("preserves blueprint filtering, links and escapes around the location", () => {
		const line = chat("*here* [special-item=0abc] [gps=2,3] https://example.org/a_b");
		expect(discordContent(line, true)).toBe(`${ada}\\*here\\* \\<blueprint\\> 📍 (2, 3) https://example.org/a_b`);
	});

	it("uses the existing host payload and ignores notifications, author names and inbound tags", () => {
		const legacy = ChatEvent.fromJSON({instance_name: "Dev", datetime: "", message: chat("[gps=1,2]").message});
		expect(discordContent(legacy, true)).toBe(`${ada}📍 (1, 2)`);
		const kick = actionLine("KICK", "Ada was kicked. Reason: [gps=1,2]", new Set())!;
		expect(discordContent(kick, true)).toBe(kick.message);
		const author = actionLine("CHAT", "\\[gps=1,2\\]: [gps=3,4]", new Set())!;
		expect(discordContent(author, true)).toBe("**`\\[gps=1,2\\]`**: 📍 (3, 4)");
		expect(sanitiseForFactorio("hello [gps=4,5]")).not.toContain("gps");
	});

	it("renders the draft chat sample through the same formatter before the template", () => {
		const format = MessageTemplate.parse("[{instance_name}] {content}");
		const line = chat("Copper is running low [gps=-23.5,18,nauvis]");
		for (const enabled of [true, false]) {
			expect(exampleMessage("CHAT", "Dev", format, 0, enabled)).toBe(`[Dev] ${discordContent(line, enabled)}`);
		}
	});

	it("defaults to readable pings and preserves the opt-out across CLI, seeds and audits", () => {
		expect(plugin.controllerConfigFields![PING_COORDINATES].initialValue).toBe(true);
		expect(exportSettings(null, {}).ping_coordinates).toBe(true);
		const edits = parseSettings(null, {"ping-coordinates": "off"}, true);
		expect(edits).toEqual([{owner: null, field: PING_COORDINATES, value: false}]);
		expect(parseSeed({version: 1, controller: {ping_coordinates: false}}, [])).toEqual(edits);
		expect(exportSettings(null, {[PING_COORDINATES]: false}).ping_coordinates).toBe(false);
		expect(JSON.parse(auditChange("Controller", PING_COORDINATES, false, true)!))
			.toMatchObject({before: "Coordinates", after: "As typed"});
	});
});
