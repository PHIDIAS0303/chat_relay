import {describe, expect, it} from "vitest";

import {splitMessage} from "../../discord/bot.js";

describe("splitMessage", () => {
	it("sends a line that fits as it is, and nothing for an empty one", () => {
		expect(splitMessage("hello there", 20)).toEqual(["hello there"]);
		expect(splitMessage("", 20)).toEqual([]);
	});

	it("breaks a long line between words, and each piece fits", () => {
		const line = "one two three four five six";
		const pieces = splitMessage(line, 10);

		expect(pieces).toEqual(["one two", "three", "four five", "six"]);
		expect(pieces.join(" ")).toBe(line);
		expect(pieces.every(piece => piece.length <= 10)).toBe(true);
	});

	it("breaks at a line break before a space", () => {
		expect(splitMessage("alpha beta\ngamma delta", 16)).toEqual(["alpha beta", "gamma delta"]);
	});

	it("cuts a word that is longer than a piece, without losing any of it", () => {
		expect(splitMessage("abcdefghij", 4)).toEqual(["abcd", "efg", "hij"]);
	});

	it("keeps a backslash with the character it escapes", () => {
		// Cut after four, the first piece would end in the backslash and the second start a quote.
		expect(splitMessage("abc\\>def", 4)).toEqual(["abc", "\\>d", "ef"]);
	});

	it("cuts after a backslash that is itself escaped", () => {
		expect(splitMessage("ab\\\\cdef", 4)).toEqual(["ab\\\\", "cde", "f"]);
	});

	it.each([
		["a heading", "aaaa bbbb # cc", ["aaaa bbbb", "\\# cc"]],
		["a quote", "aaaa bbbb > cc", ["aaaa bbbb", "\\> cc"]],
		["a list", "aaaa bbbb - cc", ["aaaa bbbb", "\\- cc"]],
		["a list with a star", "aaaa bbbb * cc", ["aaaa bbbb", "\\* cc"]],
		["small text", "aaaa bbbb -# c", ["aaaa bbbb", "\\-# c"]],
		["a numbered list", "aaaa bbbb 1. c", ["aaaa bbbb", "1\\. c"]],
	])("starts no piece that continues a line with %s", (_name, line, pieces) => {
		expect(splitMessage(line, 10)).toEqual(pieces);
	});

	it("leaves what starts a line of its own as it was written", () => {
		expect(splitMessage("aaaa bbbb\n# heading", 10)).toEqual(["aaaa bbbb", "# heading"]);
	});

	it("keeps every piece within the limit, the backslash it adds included", () => {
		const pieces = splitMessage(`${"x".repeat(25)}#${"y".repeat(30)}`, 10);

		expect(pieces.every(piece => piece.length <= 10)).toBe(true);
		expect(pieces.join("").replaceAll("\\", "")).toBe(`${"x".repeat(25)}#${"y".repeat(30)}`);
	});
});
