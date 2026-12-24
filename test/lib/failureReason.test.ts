import {expect, it, vi} from "vitest";
import {ChangedText, networkCode, reasonOf} from "../../lib/diagnostics.js";

it("gives the reason of any thrown value on one line", () => {
	expect(reasonOf(new Error("disk\n\u001b[31mfull\u202e\u0000"))).toBe("disk [31mfull");
	expect(reasonOf("plain text")).toBe("plain text");
	expect(reasonOf(undefined)).toBe("undefined");
	expect(reasonOf(new TypeError())).toBe("TypeError");
});

it("still reports failures when an error cannot be inspected", () => {
	const inaccessible = Object.defineProperty(new Error(), "cause", {get() { throw new Error(); }});
	const wrapped = new Error("offline", {cause: Object.create(null)});
	for (const err of [Object.create(null), {toString: 1}, inaccessible, wrapped]) {
		expect(reasonOf(err)).toBe("unknown error");
		expect(networkCode(err)).toBe("");
	}
});

it("adds what caused a failed connection", () => {
	const refused = Object.assign(new AggregateError([]), {code: "ECONNREFUSED"});
	expect(reasonOf(new TypeError("fetch failed", {cause: refused}))).toBe("fetch failed (ECONNREFUSED)");
});

it("names a network failure without the message of the error", () => {
	const refused = Object.assign(new Error("https://secret"), {code: "ECONNREFUSED"});
	expect(networkCode(refused)).toBe("ECONNREFUSED");
	expect(networkCode(new TypeError("secret", {cause: refused}))).toBe("ECONNREFUSED");
	expect(networkCode(new DOMException("secret", "AbortError"))).toBe("timeout");
	expect(networkCode(new DOMException("secret", "TimeoutError"))).toBe("timeout");
	for (const other of [new Error("secret"), Object.assign(new Error(), {code: "a secret"}), "secret", null]) {
		expect(networkCode(other)).toBe("");
	}
});

it("shortens a long reason without splitting a character", () => {
	expect(reasonOf(`${" ".repeat(601)}🚀`)).toBe("…");
	expect(reasonOf(new Error("x".repeat(300)))).toBe("x".repeat(300));
	expect(reasonOf(new Error(`${"x".repeat(299)}🚀🚀`))).toBe(`${"x".repeat(299)}🚀…`);
});

it("writes a repeated failure once, and again when it changed or came back", () => {
	const write = vi.fn();
	const failures = new ChangedText<string>(write);
	for (const text of ["full", "full", "denied"]) { failures.report("disk", text); }
	failures.report("network", "denied");
	failures.forget("disk");
	failures.report("disk", "denied");
	expect(write.mock.calls.flat()).toEqual(["full", "denied", "denied", "denied"]);
});
