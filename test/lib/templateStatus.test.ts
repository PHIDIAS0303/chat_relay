import {describe, expect, it} from "vitest";
import {NOTICES} from "../../lib/notices.js";
import {
	destinations, noticeChoice, sharedChannels, type NoticeTarget, type Pair, type Route,
} from "../../web/noticeChoices.js";
import {channelStatus, deliveryStatus} from "../../web/noticeStatus.js";

// Same display name, different IDs. Discord delivers by ID.
const channel = (channelId: string) => (
	{channelId, channelName: "chat", guildId: "1", guildName: "Dev", guildIcon: null}
);
const a = channel("A");
const b = channel("B");
const c = channel("C");
const target = (owner: number | null, chat: Route, maintenance: Route = "missing"): NoticeTarget => (
	{owner, name: owner === null ? "Default" : `Dev ${owner}`, chat, maintenance, off: false, skipped: false}
);

const off: Pair = [false, false];
const regular: Pair = [true, false];
const maintenance: Pair = [false, true];
const both: Pair = [true, true];

describe("draft delivery", () => {
	const {field: enabled, maintenanceField: aux, bothField: copy} = NOTICES.RESEARCH;
	it.each([
		["disabled wins over stored destinations", [aux, copy], true, off],
		["one channel keeps a saved maintenance choice dormant", [enabled, aux], false, regular],
		["both requires a separate maintenance channel", [enabled, aux, copy], false, regular],
		["regular works with a separate channel", [enabled], true, regular],
		["maintenance alone does not send to regular", [enabled, aux], true, maintenance],
		["both enables both destinations", [enabled, aux, copy], true, both],
	] as const)("%s", (_rule, fields, separate, expected) => {
		const draft = new Set<string>(fields);
		const choice = noticeChoice((owner, field) => owner === null && draft.has(field), NOTICES.RESEARCH);
		expect(destinations(choice, separate)).toEqual(expected);
	});
});

describe("template status", () => {
	const chat = channelStatus([target(1, a)], "chat");
	const ops = channelStatus([target(1, a, b)], "maintenance");
	const pending = channelStatus([target(1, "checking")], "chat");
	const denied = channelStatus([target(1, "unavailable")], "chat");
	const missing = channelStatus([target(1, "missing"), target(2, "checking")], "chat");
	const empty = channelStatus([target(1, a), target(2, b)], "maintenance");
	const skipped = channelStatus([{...target(1, a), skipped: true}, target(2, b)], "maintenance");
	const disabled = channelStatus([], "chat");
	it.each([
		["a disabled event needs no permissions", [], false, "off", "Off", "Off"],
		["all instances off precedes access", [disabled], false, "off", "Off", "Off · All instances are off"],
		["a regular route is on", [chat], true, "on", "On", "On · Regular"],
		["a maintenance route is on", [ops], true, "on", "On", "On · Maintenance"],
		["both routes are named in order", [chat, ops], true, "on", "On", "On · Regular and Maintenance"],
		["a real lookup is pending", [pending], true, "checking", "Checking channels…", "Checking channels…"],
		["a refusal names the inaccessible side", [denied, ops], true, "warning", "Check access",
			"Check regular channel access"],
		["a reader without lookup access is never left waiting", [pending], false, "warning", "Check access",
			"Check access · Cannot verify Discord channels"],
		["a known gap stays visible during a real lookup", [missing], true, "warning", "Needs a channel",
			"Needs a channel · Checking channels… · No regular channel for Dev 1"],
		["a known gap never promises a forbidden lookup", [missing], false, "warning", "Needs a channel",
			"Needs a channel · No regular channel for Dev 1"],
		["a denied reader sees gaps across selected sides", [pending, empty], false, "warning", "Needs a channel",
			"Needs a channel · No maintenance channel for Dev 1, Dev 2"],
		["a refusal does not conceal missing destinations", [denied, empty], true, "warning", "Needs a channel",
			"Needs a channel · Check regular channel access · No maintenance channel for Dev 1, Dev 2"],
		["a skipped channel is distinct from an empty picker", [skipped], true, "warning", "Needs a channel",
			"Needs a channel · Maintenance channel skipped for Dev 1 · No maintenance channel for Dev 2"],
	] as const)("%s", (_rule, checks, canAskBot, icon, label, description) => {
		expect(deliveryStatus(checks, canAskBot)).toEqual({icon, label, description});
	});
});

describe("shared channels for joins and leaves", () => {
	it.each([
		["one instance can reconnect", [target(1, a)], regular, regular, true, false],
		["matching names alone cannot transfer", [target(1, a), target(2, b)], regular, regular, true, false],
		["two instances can use the same regular channel", [target(1, a), target(2, a)], regular, regular, true, true],
		["a leave can meet a later join", [target(1, a, b), target(2, b, c)], regular, maintenance, false, true],
		["a join can meet a later leave", [target(1, a, b), target(2, b, c)], maintenance, regular, false, true],
		["split destinations cannot reconnect", [target(1, a, b)], regular, maintenance, false, false],
		["a disabled leave cannot pair", [target(1, a), target(2, a)], both, off, false, false],
		["the default row is never an instance", [target(null, a), target(1, a)], regular, regular, true, false],
		["off instances cannot transfer", [target(1, a), {...target(2, a), off: true}], regular, regular, true, false],
		["unverified routes are not IDs", [target(1, "unavailable", "checking"), target(2, "missing")],
			both, both, false, false],
	] as const)("%s", (_rule, targets, join, leave, same, different) => {
		expect(sharedChannels(targets, join, leave)).toEqual({same, different});
	});

	it("agrees with every origin and destination pair in 43,904 three-instance configurations", () => {
		// 14 states per instance: off, or two picks from three channels and an unresolved choice.
		// The same channel cannot be a second destination for this instance.
		const rows = (owner: number) => {
			const options = [{...target(owner, a, b), off: true}];
			for (const chat of [a, b, c, "missing"] as const) {
				for (const aux of [a, b, c, "checking"] as const) {
					if (chat !== aux) { options.push(target(owner, chat, aux)); }
				}
			}
			return options;
		};
		const configurations = rows(1).flatMap(one => rows(2).flatMap(two => rows(3).map(three => (
			[target(null, a, c), one, two, three]
		))));
		const choices = [off, regular, maintenance, both];
		let compared = 0;
		for (const targets of configurations) {
			for (const join of choices) {
				for (const leave of choices) {
					const expected = comparePairs(targets, join, leave);
					const actual = sharedChannels(targets, join, leave);
					expect(actual, JSON.stringify({targets, join, leave})).toEqual(expected);
					compared += 1;
				}
			}
		}
		expect(compared).toBe(43_904);
	});
});

// Deliberately try every pair of instances instead of reproducing the production single pass.
function comparePairs(targets: NoticeTarget[], join: Pair, leave: Pair) {
	const active = targets.filter(row => row.owner !== null && !row.off);
	function accepts(row: NoticeTarget, pair: Pair, id: string) {
		return (pair[0] && typeof row.chat !== "string" && row.chat.channelId === id)
			|| (pair[1] && typeof row.maintenance !== "string" && row.maintenance.channelId === id);
	}
	const result = {same: false, different: false};
	for (const from of active) {
		for (const to of active) {
			if (["A", "B", "C"].some(id => accepts(from, leave, id) && accepts(to, join, id))) {
				result[from.owner === to.owner ? "same" : "different"] = true;
			}
		}
	}
	return result;
}
