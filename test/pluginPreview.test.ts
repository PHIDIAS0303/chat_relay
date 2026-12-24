import {Check as matches} from "@sinclair/typebox/value";
import {afterEach, describe, expect, it, vi} from "vitest";
import {PluginNoticesRequest, PluginTemplatesRequest, type PluginTemplateNotice} from "../lib/notices.js";
import {startWithDemo} from "./demoPlugin.js";

/* The example of a plugin event, as the dashboard asks for it. */

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("The dashboard preview of a plugin event", () => {
	it("shows the time at which it is asked for, not when the controller started", async () => {
		vi.useFakeTimers({now: new Date("2026-03-04T05:06:07Z"), toFake: ["Date"]});
		const {call} = await startWithDemo({event: {template: "Found at {utctime:T}"}});
		vi.setSystemTime(new Date("2026-03-04T17:30:00Z"));
		const {events} = await call(new PluginTemplatesRequest());
		expect(events).toMatchObject([{key: "demo.found", sample: "Found at 17:30:00"}]);
		expect(await call(new PluginNoticesRequest())).toMatchObject([{sample: "Found at 17:30:00"}]);
	});

	it.each([
		["short", "2026-05-01T12:00:00Z"], ["long", "2026-09-23T12:00:00Z"],
	])("offers the event within what Clusterio accepts, after a start on a %s date", async (_, start) => {
		vi.useFakeTimers({now: new Date(start), toFake: ["Date"]});
		const template = `${"{utctime:F}".repeat(4)}{a}{b}{c}{d}`;
		// Just short enough on the first of May. An example may have 512 characters.
		const example = {a: "x".repeat(100), b: "x".repeat(100), c: "x".repeat(100), d: "x".repeat(100)};
		const {call} = await startWithDemo({event: {template, example}});
		const sample = async () => {
			const answer = await call(new PluginTemplatesRequest());
			expect(matches(PluginTemplatesRequest.Response.jsonSchema, answer)).toBe(true);
			const events: PluginTemplateNotice[] = answer.events;
			return events[0].sample;
		};
		vi.setSystemTime(new Date("2026-05-01T12:00:00Z"));
		expect(await sample()).toContain("1 May 2026");
		vi.setSystemTime(new Date("2026-09-23T12:00:00Z"));
		expect(await sample()).toContain("23 September 2026");
	});
});
