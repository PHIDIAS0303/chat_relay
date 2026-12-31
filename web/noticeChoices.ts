import type {NOTICES, NoticeKind} from "../index.js";
import type {ChannelPlace} from "../lib/lookupMessages.js";
import type {Choices} from "../lib/pluginSettings.js";
import type {Owner} from "../lib/settings.js";
import type {ReviewedSettings} from "../lib/settingsSave.js";
import {SIDES} from "../lib/sides.js";

export type Pair = [regular: boolean, maintenance: boolean];
export type Route = (ChannelPlace & {channelId: string}) | "missing" | "checking" | "unavailable";

export interface NoticeTarget {
	owner: Owner;
	name: string;
	chat: Route;
	maintenance: Route;
	skipped: boolean;
	off: boolean;
}

export function noticeChoice(get: ReviewedSettings["get"], notice: typeof NOTICES[NoticeKind]) {
	return {
		enabled: get(null, notice.field) === true,
		maintenance: get(null, notice.maintenanceField) === true,
		both: get(null, notice.bothField) === true,
	};
}

/** The two checkboxes, in the order of SIDES. A single channel keeps the saved route dormant. */
export function destinations({enabled, maintenance, both}: Choices[string], separate: boolean): Pair {
	return [enabled && (!separate || !maintenance || Boolean(both)), enabled && separate && maintenance];
}

// PresenceDelivery combines a join and leave only where both can post to the same channel ID.
// Compare each row to itself and to earlier rows, without enumerating every pair of instances.
export function sharedChannels(targets: readonly NoticeTarget[], join: Pair, leave: Pair) {
	const joins = new Set<string>();
	const leaves = new Set<string>();
	let same = false;
	let different = false;
	for (const target of targets) {
		if (target.owner === null || target.off) { continue; }
		const ids = (pair: Pair) => SIDES.flatMap((side, i) => {
			const route = target[side];
			return pair[i] && typeof route !== "string" ? [route.channelId] : [];
		});
		const arriving = ids(join);
		const departing = ids(leave);
		if (arriving.some(id => departing.includes(id))) { same = true; }
		if (arriving.some(id => leaves.has(id)) || departing.some(id => joins.has(id))) { different = true; }
		for (const id of arriving) { joins.add(id); }
		for (const id of departing) { leaves.add(id); }
	}
	return {same, different};
}
