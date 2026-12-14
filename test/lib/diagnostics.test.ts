import {describe, expect, it} from "vitest";

import {ChangeReporter, OncePerKey, type Diagnostic} from "../../lib/diagnostics.js";

const warn = (text: string): Diagnostic => ({level: "warn", text});

function recorder() {
	const written: string[] = [];
	const reporter = new ChangeReporter(diagnostic => written.push(diagnostic.text));

	return {written, reporter};
}

describe("ChangeReporter", () => {
	it("writes a line when it appears and not again while it stays", () => {
		const {written, reporter} = recorder();

		reporter.report([warn("a"), warn("b")]);
		reporter.report([warn("a"), warn("c")]);

		expect(written).toEqual(["a", "b", "c"]);
	});

	it("writes a line again when it went away and came back", () => {
		const {written, reporter} = recorder();

		reporter.report([warn("a")]);
		reporter.report([]);
		reporter.report([warn("a")]);

		expect(written).toEqual(["a", "a"]);
	});

	it("writes everything again after a reset", () => {
		const {written, reporter} = recorder();

		reporter.report([warn("a")]);
		reporter.reset();
		reporter.report([warn("a")]);

		expect(written).toEqual(["a", "a"]);
	});
});

describe("OncePerKey", () => {
	it("runs once for each key until it is reset", () => {
		const ran: string[] = [];
		const guard = new OncePerKey<string>();

		guard.once("x", () => ran.push("x"));
		guard.once("x", () => ran.push("x"));
		guard.once("y", () => ran.push("y"));
		guard.reset();
		guard.once("x", () => ran.push("x"));

		expect(ran).toEqual(["x", "y", "x"]);
	});

	it("runs again for a key that was forgotten", () => {
		const ran: string[] = [];
		const guard = new OncePerKey<string>();

		guard.once("x", () => ran.push("x"));
		guard.once("y", () => ran.push("y"));
		guard.forget("x");
		guard.once("x", () => ran.push("x"));
		guard.once("y", () => ran.push("y"));

		expect(ran).toEqual(["x", "y", "x"]);
	});
});
