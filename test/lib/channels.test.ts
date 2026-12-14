import {describe, expect, it} from "vitest";

import {
	ChannelDirectory, parseChannelSetting, type InstanceView,
} from "../../lib/channels.js";
import type {Diagnostic} from "../../lib/diagnostics.js";

const A = "123456789012345678";
const B = "223456789012345678";
const D = "323456789012345678";

const instance = (id: number, name: string, channel: unknown = null, running = true): InstanceView => (
	{id, name, running, channel}
);
const texts = (diagnostics: readonly Diagnostic[]) => diagnostics.map(diagnostic => diagnostic.text);

describe("parseChannelSetting", () => {
	it("accepts a channel ID, with or without spaces around it", () => {
		expect(parseChannelSetting(`  ${A} `)).toEqual({kind: "channel", id: A});
	});

	it.each([null, ""])("reads %j as unset", (value) => {
		expect(parseChannelSetting(value)).toEqual({kind: "unset"});
	});

	it("reads off as off, however it is written", () => {
		expect(parseChannelSetting(" Off ")).toEqual({kind: "off"});
	});

	it.each(["general", "1234567890123456", "12345678901234567890", {}])("rejects %j, which is not an ID", (value) => {
		expect(parseChannelSetting(value)).toEqual({kind: "invalid", problem: "is not a Discord channel ID"});
	});

	it("rejects a number and says why", () => {
		expect(parseChannelSetting(123456789012345678)).toEqual({
			kind: "invalid",
			problem: expect.stringContaining("stored as a number"),
		});
	});
});

describe("ChannelDirectory", () => {
	const chatOnly = {host: "chat", instanceMaintenance: false} as const;
	const one = instance(1, "One");
	const two = instance(2, "Two", B);
	const off = instance(3, "Three", "off");
	const typo = instance(4, "Four", "general");
	const stopped = instance(5, "Five", null, false);

	describe("routeFor", () => {
		const directory = new ChannelDirectory(D, [one, two, off, typo]);

		it("uses the default for an instance without its own channel", () => {
			expect(directory.routeFor(one)).toEqual({kind: "channel", source: "default", id: D});
		});

		it("lets the instance setting win", () => {
			expect(directory.routeFor(two)).toEqual({kind: "channel", source: "instance", id: B});
		});

		it("relays nothing for an instance set to off", () => {
			expect(directory.routeFor(off)).toEqual({kind: "off", source: "instance"});
			expect(directory.channelFor(off)).toBeNull();
		});

		it("does not fall through to the default when the instance setting is mistyped", () => {
			expect(directory.routeFor(typo).kind).toBe("invalid");
			expect(directory.channelFor(typo)).toBeNull();
		});

		it("is unset when nothing is configured", () => {
			const empty = new ChannelDirectory(null, [one]);

			expect(empty.routeFor(one)).toEqual({kind: "unset"});
			expect(empty.hasInstanceChannel()).toBe(false);
		});

		it("treats off in the default as off for every instance without its own channel", () => {
			const silenced = new ChannelDirectory("off", [one, two]);

			expect(silenced.routeFor(one)).toEqual({kind: "off", source: "default"});
			expect(silenced.channelFor(two)).toBe(B);
			expect(silenced.defaultChannel).toBeNull();
		});

		it("relays nothing through a mistyped default", () => {
			const mistyped = new ChannelDirectory("#chat", [one]);

			expect(mistyped.channelFor(one)).toBeNull();
			expect(mistyped.defaultChannel).toBeNull();
		});
	});

	describe("maintenanceFor", () => {
		const directory = new ChannelDirectory(D, [one, two, off], A);
		it("inherits the maintenance channel independently and respects Off", () => {
			expect(directory.maintenanceFor()).toBe(A);
			expect(directory.maintenanceFor(two)).toBe(A);
			expect(directory.maintenanceFor({...one, maintenance: B})).toBe(B);
			expect(directory.maintenanceFor({...one, maintenance: D})).toBeNull();
			expect(directory.maintenanceFor({...one, maintenance: "typo"})).toBeNull();
			expect(directory.maintenanceFor({...off, maintenance: A})).toBeNull();
		});

		it("uses the same inheritance and opt-out rules for chat and maintenance", () => {
			expect(directory.destination({...one, maintenance: "   "}, true)).toEqual({chat: D, maintenance: A});
			expect(directory.destination({...one, maintenance: "off"}, true)).toBeNull();
			expect(directory.destination({...one, maintenance: D}, true)).toBeNull();
			expect(directory.destination({...one, maintenance: "bad"}, false)).toEqual({chat: D, maintenance: null});
			expect(directory.destination(off, false)).toBeNull();
		});

		it("checks access to maintenance channels without adding chat listeners", () => {
			expect(directory.listeners(A)).toEqual([]);
			expect([...directory.usage({...chatOnly, instanceMaintenance: true}).values()].flat())
				.toContain("Two maintenance");
			expect([...directory.usage(chatOnly).keys()]).not.toContain(A);
		});
	});

	describe("listeners", () => {
		it("are the running instances that use the channel", () => {
			const directory = new ChannelDirectory(D, [one, two, stopped]);

			expect(directory.listeners(D).map(found => found.name)).toEqual(["One"]);
			expect(directory.listeners(B).map(found => found.name)).toEqual(["Two"]);
			expect(directory.listeners(A)).toEqual([]);
		});
	});

	describe("usage", () => {
		it("lists every channel with what uses it, running or not", () => {
			const directory = new ChannelDirectory(D, [one, two, stopped]);

			expect([...directory.usage(chatOnly)]).toEqual([[D, ["One", "Five", "host notices"]], [B, ["Two"]]]);
		});

		it("counts the default channel for host notices alone, while they are on", () => {
			const directory = new ChannelDirectory(D, [two], A);

			expect([...directory.usage(chatOnly)]).toEqual([[B, ["Two"]], [D, ["host notices"]]]);
			expect([...directory.usage({...chatOnly, host: null})]).toEqual([[B, ["Two"]]]);
			expect([...directory.usage({...chatOnly, host: "maintenance"})])
				.toEqual([[B, ["Two"]], [A, ["host maintenance"]]]);
		});
	});

	describe("problems", () => {
		it("finds nothing wrong with a working setup", () => {
			expect(new ChannelDirectory(D, [one, two, off]).problems()).toEqual([]);
			expect(new ChannelDirectory("off", [one]).problems()).toEqual([]);
		});

		it("names a mistyped instance channel", () => {
			expect(texts(new ChannelDirectory(D, [one, typo]).problems())).toEqual([
				"chat_relay.channel_id of instance Four is not a Discord channel ID." +
				" Nothing is relayed for the instance.",
			]);
		});

		it("names a mistyped default, as a warning", () => {
			expect(new ChannelDirectory("#chat", [two]).problems()).toEqual([{
				level: "warn",
				text: "chat_relay.default_channel_id is not a Discord channel ID. Nothing is relayed through it.",
			}]);
		});

		it("lists the instances without a channel in one line", () => {
			expect(texts(new ChannelDirectory(null, [one, two, instance(6, "Six")]).problems())).toEqual([
				"No Discord channel for One, Six: set chat_relay.default_channel_id on the controller or" +
				" chat_relay.channel_id on the instance. Their chat is not relayed.",
			]);
		});
	});
});
