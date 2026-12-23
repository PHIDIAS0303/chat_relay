import {describe, expect, it} from "vitest";

import {escapeMarkup, parseMarkup} from "../../lib/markup.js";

describe("parseMarkup", () => {
	it("keeps escaped provider values literal inside formatted templates", () => {
		const value = "nauvis_7 *foo* ~~~ [text] <t:123:T> \\ **name**";
		const escaped = escapeMarkup(value);
		expect(parseMarkup(escaped)).toEqual([value]);
		expect(parseMarkup(`**${escaped}**`)).toEqual([{style: "bold", children: [value]}]);
	});

	it("keeps adjacent bold instance names and player names separate", () => {
		expect(parseMarkup("**Nauvis Hub****`Ada`**: hi")).toEqual([
			{style: "bold", children: ["Nauvis Hub"]},
			{style: "bold", children: [{style: "code", text: "Ada"}]},
			": hi",
		]);
	});

	it.each([
		["**a**", "bold"],
		["*a*", "italic"],
		["_a_", "italic"],
		["__a__", "underline"],
		["~~a~~", "strike"],
		["||a||", "spoiler"],
	])("reads %s as %s", (text, style) => {
		expect(parseMarkup(text)).toEqual([{style, children: ["a"]}]);
	});

	it("reads a chat line as an instance sends it: code inside bold, then text", () => {
		expect(parseMarkup("**`Ada`**: anyone have spare iron?")).toEqual([
			{style: "bold", children: [{style: "code", text: "Ada"}]},
			": anyone have spare iron?",
		]);
	});

	it("nests one style in another", () => {
		expect(parseMarkup("**bold and *italic***")).toEqual([
			{style: "bold", children: ["bold and ", {style: "italic", children: ["italic"]}]},
		]);
	});

	it.each([
		["<t:1796803503:R>", "R"],
		["<t:1796803503:s>", "s"],
		// Without a style Discord writes the date and the time.
		["<t:1796803503>", "f"],
	])("reads %s as a time in style %s", (text, format) => {
		expect(parseMarkup(`at ${text}.`)).toEqual(["at ", {style: "timestamp", seconds: 1796803503, format}, "."]);
	});

	it.each(["<t:1796803503:x>", "<t:soon>", "<t:>"])("leaves %s, which Discord shows as typed, as text", (text) => {
		expect(parseMarkup(text)).toEqual([text]);
	});

	it("reads no time inside code", () => {
		expect(parseMarkup("`<t:1796803503:R>`")).toEqual([{style: "code", text: "<t:1796803503:R>"}]);
	});

	it("formats nothing inside code", () => {
		expect(parseMarkup("`**a** _b_`")).toEqual([{style: "code", text: "**a** _b_"}]);
	});

	it.each(["{instance_name} and {foo_bar_baz}", "a * b * c", "**open and ~~open"])("leaves %s as typed", (text) => {
		expect(parseMarkup(text)).toEqual([text]);
	});
});

it("keeps a style that spans two lines, as Discord does", () => {
	expect(parseMarkup("**A\n3** left")).toEqual([{style: "bold", children: ["A\n3"]}, " left"]);
});
