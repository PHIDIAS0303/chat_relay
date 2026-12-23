import {describe, expect, it} from "vitest";
import {ChatEvent, plugin, sanitiseForFactorio} from "../../index.js";
import {MessageTemplate} from "../../lib/messages.js";
import {actionLine} from "../../lib/outbound.js";
import {discordContent, formatPings, PING_MODES} from "../../lib/pings.js";
import {exampleMessage} from "../../lib/samples.js";
import {auditChange, PING_COORDINATES} from "../../lib/settings.js";
import {exportSettings, parseSeed, parseSettings} from "../../lib/transfer.js";

const ada = "**`Ada`**: ";
function chat(text: string, action = "CHAT") {
	return actionLine(action, `Ada: ${text}`, new Set())!;
}

describe("Factorio GPS in outbound Discord chat", () => {
	it("uses only named surfaces for readable pings and leaves hidden and raw modes alone", () => {
		const line = chat("[gps=2,3,mod_base] [gps=4,5] [gps=6,7,missing]");
		const lookedUp: string[] = [];
		const icon = (id: string) => {
			lookedUp.push(id);
			return id === "mod_base" ? "<:planet:123456789012345678>" : "";
		};
		expect(formatPings(line, "off", icon).content).toBeNull();
		expect(formatPings(line, "as-typed", icon).content).toBe(line.message);
		expect(lookedUp).toEqual([]);
		expect(formatPings(line, "map-preview", icon)).toEqual({
			content: `${ada}<:planet:123456789012345678> mod\\_base (2, 3) 📍 (4, 5) 📍 missing (6, 7)`,
			point: {x: 2, y: 3, surface: "mod_base"},
		});
		expect(lookedUp).toEqual(["mod_base", "missing"]);
	});
	it("keeps every readable pin but only previews the first valid unescaped surface", () => {
		const line = chat("[gps=bad] [gps=-2.5,3,my_base] [gps=4,5,nauvis]");
		expect(formatPings(line, "map-preview")).toEqual({
			point: {x: -2.5, y: 3, surface: "my_base"}, content: discordContent(line, "coordinates"),
		});
		expect(formatPings(chat("[gps=1,2]"), "map-preview").point?.surface).toBeNull();
		expect(formatPings(line, "coordinates")).toEqual(formatPings(line, "map-preview"));
		for (const mode of PING_MODES.filter(value => value === "off" || value === "as-typed")) {
			expect(formatPings(line, mode).point).toBeUndefined();
		}
	});

	it.each(["CHAT", "SHOUT"])("formats multiple locations inline in %s without guessing a surface", action => {
		const line = chat("Go [gps=-23.5,18,nauvis], then [gps=1,2]!", action);
		expect(discordContent(line, "coordinates")).toBe(`${ada}Go 📍 Nauvis (-23.5, 18), then 📍 (1, 2)!`);
		expect(discordContent(line, "as-typed")).toBe(`${ada}Go \\[gps=-23.5,18,nauvis\\], then \\[gps=1,2\\]!`);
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
		expect(discordContent(chat(input), "coordinates")).toBe(ada + expected);
	});

	it.each([
		"[[gps=1,2]", "[[gps=3,4,nauvis]]",
		"[gps=,]", "[gps=1,]", "[gps=1,2, ]", "[gps=1,2,3,4]", "[gps=1e5,2]", "[gps=NaN,3]",
		"[gps=1]", "[gps=.,2]", "[gps=--2,3]", "[gps=-99999999999,2]", "[gps=1,2", "[item=iron-plate]",
	])("leaves %s as typed without hiding a subsequent valid ping", input => {
		const original = chat(input);
		expect(discordContent(original, "coordinates")).toBe(original.message);
		expect(discordContent(chat(`${input} [gps=4,5]`), "coordinates")).toBe(`${original.message} 📍 (4, 5)`);
	});

	it("preserves blueprint filtering, links and escapes around the location", () => {
		const line = chat("*here* [special-item=0abc] [gps=2,3] https://example.org/a_b");
		expect(discordContent(line, "coordinates"))
			.toBe(`${ada}\\*here\\* \\<blueprint\\> 📍 (2, 3) https://example.org/a_b`);
	});

	it("uses the existing host payload and ignores notifications, author names and inbound tags", () => {
		const legacy = ChatEvent.fromJSON({instance_name: "Dev", datetime: "", message: chat("[gps=1,2]").message});
		expect(discordContent(legacy, "coordinates")).toBe(`${ada}📍 (1, 2)`);
		const kick = actionLine("KICK", "Ada was kicked. Reason: [gps=1,2]", new Set())!;
		expect(discordContent(kick, "coordinates")).toBe(kick.message);
		const author = actionLine("CHAT", "\\[gps=1,2\\]: [gps=3,4]", new Set())!;
		expect(discordContent(author, "coordinates")).toBe("**`\\[gps=1,2\\]`**: 📍 (3, 4)");
		expect(sanitiseForFactorio("hello [gps=4,5]")).not.toContain("gps");
	});

	it.each(["CHAT", "SHOUT"])("drops standalone %s pings before adding the template or player name", action => {
		for (const text of ["[gps=1,2]", "[gps=-23.5,18,nauvis] [gps=.5,-4]", "[gps=1,2][gps=3,4]"]) {
			expect(discordContent(chat(text, action), "off")).toBeNull();
		}
	});

	it.each([
		["[gps=1,2] Meet here", "Meet here"],
		["Copper is running low [gps=-23.5,18,nauvis]", "Copper is running low"],
		["Meet [gps=1,2] near [gps=3,4,Gleba]!", "Meet near!"],
		["iron[gps=1,2]ore", "iron ore"],
		["[gps=1,2] *go*  now [gps=4,5]", "\\*go\\*  now"],
		["[gps=bad] [[gps=1,2] [gps=3,4]", "\\[gps=bad\\] \\[\\[gps=1,2\\]"],
	])("removes only valid pings from %s in Off mode", (text, expected) => {
		expect(discordContent(chat(text), "off")).toBe(ada + expected);
	});

	it("leaves other notifications and ordinary chat alone when off", () => {
		const kick = actionLine("KICK", "Ada was kicked. Reason: [gps=1,2]", new Set())!;
		expect(discordContent(kick, "off")).toBe(kick.message);
		const line = chat("keep  this [item=iron-plate]");
		expect(discordContent(line, "off")).toBe(line.message);
	});

	it("renders the draft chat sample through the same formatter before the template", () => {
		const format = MessageTemplate.parse("[{instance_name}] {content}");
		const line = chat("Copper is running low [gps=-23.5,18,nauvis]");
		for (const mode of PING_MODES) {
			expect(exampleMessage("CHAT", "Dev", format, 0, mode)).toBe(`[Dev] ${discordContent(line, mode)}`);
		}
	});

	it("defaults to coordinates and preserves old boolean exports", () => {
		expect(plugin.controllerConfigFields![PING_COORDINATES].initialValue).toBe("coordinates");
		expect(exportSettings(null, {}).ping_coordinates).toBe("coordinates");
		for (const value of [true, false]) {
			const mode = value ? "coordinates" : "as-typed";
			expect(exportSettings(null, {[PING_COORDINATES]: value}).ping_coordinates).toBe(mode);
			expect(parseSeed({version: 1, controller: {ping_coordinates: value}}, []))
				.toEqual([{owner: null, field: PING_COORDINATES, value: mode}]);
		}
	});

	it("round-trips the map opt-out and keeps default exports compatible", () => {
		expect(exportSettings(null, {})).not.toHaveProperty("ping_maps");
		expect(exportSettings(null, {"chat_relay.ping_maps": false}).ping_maps).toBe(false);
		const edits = [{owner: null, field: "chat_relay.ping_maps", value: false}];
		expect(parseSeed({version: 2, controller: {ping_maps: false}}, [])).toEqual(edits);
		expect(parseSettings(null, {"ping-maps": "off"}, true)).toEqual(edits);
	});

	it.each(PING_MODES)("round trips %s through CLI, seeds and export", mode => {
		const edits = parseSettings(null, {"ping-coordinates": mode}, true);
		expect(edits).toEqual([{owner: null, field: PING_COORDINATES, value: mode}]);
		expect(parseSeed({version: 1, controller: {ping_coordinates: mode}}, [])).toEqual(edits);
		expect(exportSettings(null, {[PING_COORDINATES]: mode}).ping_coordinates).toBe(mode);
	});

	it("rejects unknown modes and records the change in the audit log", () => {
		expect(() => parseSettings(null, {"ping-coordinates": "oops"}, true)).toThrow();
		expect(JSON.parse(auditChange("Controller", PING_COORDINATES, "off", "as-typed")!))
			.toMatchObject({before: "As typed", after: "Off"});
	});
});
