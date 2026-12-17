import {
	isDiscordId, parseChannelSetting, resolveChannel, resolveDestination, sameServer,
	type ChannelId, type ChannelSetting,
} from "./channels.js";
import type {ChannelCheckResult, ChannelPlace} from "../index.js";
import type {Lookup} from "./lookups.js";

// What a row of the channel table shows in its server and channel dropdowns.
//
// Only the channel ID is stored. The server a row shows is worked out from it, by looking the
// channel up, except between choosing another server and choosing a channel in it: then the
// row holds a server and no channel, which is not a setting and cannot be saved.
//
// Nothing here imports React or Clusterio, so it runs on plain data.
//

/** What the server dropdown holds for "off": no channel, and no default either. */
export const OFF_CHOICE = "off";

/** Prefer exact IDs over name matches, even for servers with a numeric name. */
export function searchDiscord(
	input: string, entries: readonly {id: string}[], lookup?: Lookup<ChannelCheckResult>,
) {
	const text = input.trim();

	if (isDiscordId(text)) {
		if (entries.some(entry => entry.id === text)) {
			return {kind: "exact", id: text} as const;
		}

		if (!lookup || lookup.state === "asking") {
			return {kind: "checking", id: text} as const;
		}

		if (lookup.state === "answered" && lookup.result.verdict === "ok" && lookup.result.place) {
			return {kind: "channel", id: text, place: lookup.result.place} as const;
		}
	}

	return {kind: "name", query: text.toLowerCase()} as const;
}

export interface RowChannel {
	/** The ID of the server that is shown, `OFF_CHOICE`, or null for none. */
	readonly server: string | null;
	/** The ID of the channel that is shown, or null for none. */
	readonly channel: ChannelId | null;
	/** What the server and the channel are called, when Discord said. */
	readonly place: ChannelPlace | null;
	/** Both are the default's, which the row uses while it is empty: they are drawn dimmed. */
	readonly inherited: boolean;
	/** The channel is being looked up. */
	readonly loading: boolean;
	/** A server is chosen and no channel in it. A row left like this cannot be saved. */
	readonly incomplete: boolean;
}

const NONE: RowChannel = {
	server: null, channel: null, place: null, inherited: false, loading: false, incomplete: false,
};

function placeOf(lookup: Lookup<ChannelCheckResult> | undefined): ChannelPlace | null {
	return lookup?.state === "answered" ? lookup.result.place : null;
}

export type Selection = ReturnType<typeof channelSelection>;

export function rowChannel(selection: Selection, lookup?: Lookup<ChannelCheckResult>): RowChannel {
	const {assignment, id, picked} = selection;

	if (assignment === "off") {
		return {...NONE, server: OFF_CHOICE};
	}

	if (!id) {
		return {...NONE, server: picked, incomplete: assignment === "incomplete"};
	}

	const place = placeOf(lookup);

	return {
		...NONE, server: place?.guildId ?? picked, channel: id, place,
		inherited: assignment === "inherited", loading: lookup?.state === "asking",
	};
}

/** Whether a row holds a server and no channel in it. */
export function isIncomplete(setting: ChannelSetting, picked: string | null): boolean {
	return picked !== null && setting.kind === "unset";
}

/** The second dropdown always uses the chat server, including on an inherited row. */
export function maintenanceRow(
	chat: RowChannel, selection: Selection, lookup: Lookup<ChannelCheckResult> | undefined,
) {
	const place = placeOf(lookup);
	const row = {...NONE, server: chat.server};
	const route = resolveDestination(chat.channel, selection.route);

	if (!route?.maintenance || !chat.server) {
		return row;
	}

	if (place && !sameServer(place.guildId, chat.server)) {
		return row;
	}

	return {
		...row, channel: route.maintenance, place,
		inherited: selection.assignment === "inherited", loading: lookup?.state === "asking",
	};
}

type Assignment = ChannelSetting["kind"] | "incomplete" | "unknown" | "inherited";

/** Resolve a draft once for the dropdowns, the health check and the save button. */
export function channelSelection(value: string | null, fallback: string | null | undefined, picked: string | null) {
	const setting = parseChannelSetting(value);
	const incomplete = isIncomplete(setting, picked);
	const inherit = setting.kind === "unset" && picked === null;
	const route = resolveChannel(setting, parseChannelSetting(inherit ? fallback : null));
	let assignment: Assignment = route.kind;

	if (incomplete) {
		assignment = "incomplete";
	} else if (inherit && fallback === undefined) {
		assignment = "unknown";
	} else if (route.kind === "channel" && route.source === "default") {
		assignment = "inherited";
	}

	return {setting, picked, assignment, route, id: route.kind === "channel" ? route.id : null};
}
