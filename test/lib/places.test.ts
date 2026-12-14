import {describe, expect, it} from "vitest";

import {parseChannelSetting} from "../../lib/channels.js";
import {ChannelCheckResult, type ChannelPlace, type CheckVerdict} from "../../index.js";
import type {Lookup} from "../../lib/lookups.js";
import {
	OFF_CHOICE, channelSelection, isIncomplete, maintenanceRow, rowChannel, searchDiscord,
} from "../../lib/places.js";

const A = "123456789012345678";
const B = "223456789012345678";

const place = (guildId: string, channelName = "chat"): ChannelPlace => (
	{channelName, guildId, guildName: `Server ${guildId}`, guildIcon: null}
);
const answered = (where: ChannelPlace | null, verdict: CheckVerdict = "ok"): Lookup<ChannelCheckResult> => (
	{state: "answered", result: new ChannelCheckResult(verdict, null, null, [], where)}
);
const ASKING = {state: "asking"} as const;
const UNSET = parseChannelSetting(null);
const selected = (own: string | null, fallback: string | null = null) => channelSelection(own, fallback, null);

describe("Discord dropdown search", () => {
	const servers = [{id: A, name: "Solar"}, {id: B, name: A}];
	it("preserves all the digits and prioritizes the server ID over a numeric name", () => {
		expect(searchDiscord(` ${A} `, servers)).toEqual({kind: "exact", id: A});
	});
	it("checks and resolves a channel ID before searching names", () => {
		expect(searchDiscord(A, [], ASKING)).toEqual({kind: "checking", id: A});
		expect(searchDiscord(A, [], answered(place(B)))).toEqual({kind: "channel", id: A, place: place(B)});
	});
	it("falls back to names when a numeric query is not a usable ID", () => {
		expect(searchDiscord(A, [], answered(place(B), "refused"))).toEqual({kind: "name", query: A});
		expect(searchDiscord("123", servers)).toEqual({kind: "name", query: "123"});
		expect(searchDiscord(" SoLaR ", servers)).toEqual({kind: "name", query: "solar"});
	});
});

describe("channelSelection", () => {
	it("only checks the channel actually displayed in the draft", () => {
		expect(channelSelection(null, A, null).id).toBe(A);
		expect(channelSelection("  ", A, null).id).toBe(A);
		expect(channelSelection(B, A, null).id).toBe(B);
		expect(channelSelection(null, A, "g1").id).toBeNull();
		expect(channelSelection("off", A, null).id).toBeNull();
		expect(channelSelection("123", A, null).id).toBeNull();
	});

	it("distinguishes inherited channels, empty defaults and hidden defaults", () => {
		expect(channelSelection(null, A, null).assignment).toBe("inherited");
		expect(channelSelection(null, null, null).assignment).toBe("unset");
		expect(channelSelection(null, undefined, null).assignment).toBe("unknown");
		expect(channelSelection(null, "off", null).assignment).toBe("off");
		expect(channelSelection(null, "123", null).assignment).toBe("invalid");
	});

	it("does not count unfinished selections or overrides as inherited", () => {
		expect(channelSelection(null, A, "g1").assignment).toBe("incomplete");
		expect(channelSelection(B, A, "g1").assignment).toBe("channel");
		expect(channelSelection("off", A, null).assignment).toBe("off");
		expect(channelSelection("123", A, null).assignment).toBe("invalid");
	});
});

describe("maintenanceRow", () => {
	const chat = rowChannel(selected(A), answered(place("g1")));
	it("uses the same server and shows inherited and custom channels distinctly", () => {
		const found = answered(place("g1", "maintenance"));
		expect(maintenanceRow(chat, selected(null, B), found))
			.toMatchObject({server: "g1", channel: B, inherited: true});
		expect(maintenanceRow(chat, selected(B, null), found))
			.toMatchObject({server: "g1", channel: B, inherited: false});
	});

	it("inherits a whitespace-only override just like the relay", () => {
		expect(maintenanceRow(chat, selected("   ", B), answered(place("g1"))))
			.toMatchObject({channel: B, inherited: true});
	});

	it("never switches the row to another server or shows chat as its own maintenance target", () => {
		expect(maintenanceRow(chat, selected(null, B), answered(place("g2"))))
			.toMatchObject({server: "g1", channel: null});
		expect(maintenanceRow(chat, selected(A, B), answered(place("g1"))).channel).toBeNull();
		expect(maintenanceRow({...chat, channel: null}, selected(B), answered(place("g1"))).channel).toBeNull();
	});
});

describe("rowChannel", () => {
	it("shows the server and channel that the row's own ID is", () => {
		const row = rowChannel(selected(A), answered(place("g1")));

		expect(row).toMatchObject({server: "g1", channel: A, place: place("g1"), inherited: false, incomplete: false});
	});

	it("shows the channel as loading while it is looked up, under the server it was chosen in", () => {
		const row = rowChannel(channelSelection(A, null, "g2"), ASKING);

		expect(row).toMatchObject({server: "g2", channel: A, place: null, loading: true, incomplete: false});
	});

	it("goes by where Discord says the channel is, not by the server that was chosen before", () => {
		const row = rowChannel(channelSelection(A, null, "g2"), answered(place("g1")));

		expect(row.server).toBe("g1");
	});

	it("shows no server for an ID that Discord could say nothing about", () => {
		const row = rowChannel(channelSelection(A, null, null), answered(null, "refused"));

		expect(row).toMatchObject({server: null, channel: A, place: null, loading: false});
	});

	it("holds a chosen server with no channel, which is not a setting", () => {
		const row = rowChannel(channelSelection(null, B, "g2"), answered(place("g1")));

		expect(row).toMatchObject({server: "g2", channel: null, inherited: false, incomplete: true});
	});

	it("shows the default dimmed in an empty row", () => {
		const row = rowChannel(channelSelection(null, B, null), answered(place("g1", "general")));

		expect(row).toMatchObject({server: "g1", channel: B, place: place("g1", "general"), inherited: true});
		expect(row.incomplete).toBe(false);
	});

	it("identifies an inherited channel even when access is lost", () => {
		const inherited = {server: null, channel: B, inherited: true, incomplete: false};
		const using = (lookup: Lookup<ChannelCheckResult> | undefined) => (
			rowChannel(selected(null, B), lookup)
		);

		expect(using(answered(place("g1"), "refused"))).toMatchObject({...inherited, server: "g1"});
		expect(using(answered(null, "unchecked"))).toMatchObject(inherited);
		expect(using(ASKING)).toMatchObject(inherited);
		expect(using(undefined)).toMatchObject(inherited);
		expect(rowChannel(selected(null)))
			.toMatchObject({...inherited, channel: null, inherited: false});
	});

	it("shows off as a choice of the server dropdown, with no channel", () => {
		const row = rowChannel(channelSelection("off", null, "g2"));

		expect(row).toMatchObject({server: OFF_CHOICE, channel: null, inherited: false, incomplete: false});
	});

	it("keeps the chosen server beside an ID that is not one, without calling the row incomplete", () => {
		const row = rowChannel(channelSelection("12", null, "g2"));

		expect(row).toMatchObject({server: "g2", channel: null, incomplete: false});
	});
});

describe("isIncomplete", () => {
	it("is a server with no channel, and nothing else", () => {
		expect(isIncomplete(UNSET, "g1")).toBe(true);
		expect(isIncomplete(UNSET, null)).toBe(false);
		expect(isIncomplete(parseChannelSetting(A), "g1")).toBe(false);
		expect(isIncomplete(parseChannelSetting("off"), "g1")).toBe(false);
	});
});
