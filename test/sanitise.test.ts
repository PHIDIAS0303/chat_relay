import {describe, expect, it} from "vitest";

import {sanitiseForFactorio} from "../index.js";

describe("sanitiseForFactorio", () => {
	it.each([
		["[color=red]SERVER[/color]: hi", "SERVER: hi"],
		["[item=iron-plate] [gps=1,2] [tooltip=a,b] [armor=Ada] [special-item=0eNq]", ""],
		// A tag typed around another tag is not put together by taking the inner one out.
		["[col[item]or=red]SERVER[/col[item]or]", "SERVER"],
		["[co[c[item]olor=red]lor=red]x", "x"],
		// Nor by a line break or a control character that is taken out.
		["[co\nlor=red]x", "[co lor=red]x"],
		["[co\u0000lor=red]x", "x"],
	])("takes the rich text out of %j", (text, clean) => {
		expect(sanitiseForFactorio(text)).toBe(clean);
	});

	it.each(["array[0]", "[lol] [DC] [colour=red]"])("leaves %j, which is no rich text, alone", (text) => {
		expect(sanitiseForFactorio(text)).toBe(text);
	});

	it("prints the lines of a message with a space between them", () => {
		expect(sanitiseForFactorio("hello\r\nworld\t!  ")).toBe("hello world !");
	});

	it("cuts a long line by characters, not by halves of one", () => {
		const cut = sanitiseForFactorio("😀".repeat(50), 10);

		expect(cut).toBe(`${"😀".repeat(7)}...`);
	});
});
