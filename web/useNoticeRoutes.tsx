import {useEffect, useSyncExternalStore} from "react";
import {maintenanceRow, rowChannel, type RowChannel} from "../lib/places.js";
import {SIDE_NAMES, type Side} from "../lib/sides.js";
import {channelLabel} from "./ChannelLabel.js";
import {useLookups, type Lookups} from "./DiscordLookupContext.js";
import type {ChannelRow} from "./useChannelRouting.js";
import {visibleChannels} from "./useDiscord.js";

export type Route = (NonNullable<RowChannel["place"]> & {channelId: string}) | "missing" | "checking" | "unavailable";
type Target = ReturnType<typeof noticeTargets>[number];

function summarize(targets: Target[], side: Side) {
	const name = SIDE_NAMES[side];
	const words = name.toLowerCase();
	const routes = targets.map(target => target[side]);
	const isSkipped = (target: Target) => side === "maintenance" && target.skipped;
	const skipped = targets.filter(isSkipped);
	const warning = skipped.length ? `Maintenance channel skipped for ${skipped.map(t => t.name).join(", ")}` : "";
	const active = routes.filter(route => typeof route !== "string");
	const first = active[0];
	const multiple = active.some(place => place.channelId !== first.channelId);
	const missing = targets.filter(target => target[side] === "missing" && !isSkipped(target));
	const unavailable = routes.includes("unavailable");
	const checking = routes.includes("checking");
	const issues = [
		!targets.length && "All instances are off",
		unavailable && `Check ${words} channel access`,
		checking && "Checking channels…",
		warning,
		missing.length > 0 && `No ${words} channel for ${missing.map(t => t.name).join(", ")}`,
	].filter((text): text is string => Boolean(text));
	// Templates needs the affected names even when Settings uses one short label for the column.
	const status = {
		off: !targets.length, missing: Boolean(missing.length || skipped.length),
		checking, unavailable, detail: issues.join(" · "),
	};
	if (routes.length && routes.every(route => route === "missing")) {
		const label = warning ? "Channel skipped" : "No Channel Selected";
		return {name, label, empty: true, problem: warning, status};
	}
	// Use the first issue as the label when there's no channel name. Keep other instances' warnings.
	if (!first) {
		const [label = "No Channel Selected", ...rest] = issues;
		return {label, name, problem: rest.join(" · "), empty: true, status};
	}
	const label = multiple ? "Multiple channels" : channelLabel(first.channelName, first.kind);
	return {label, name, problem: status.detail, empty: false, status};
}

/** Read the pickers' existing lookups. Draft channel names never authorize a send. */
export function noticeTargets(rows: readonly ChannelRow[], channels: Lookups["channels"]) {
	function verified(row: RowChannel): Route {
		if (!row.channel) { return "missing"; }
		const lookup = channels.get(row.channel);
		if (!lookup || lookup.state === "asking") { return "checking"; }
		return lookup.state === "answered" && lookup.result.verdict === "ok" && row.place
			? {...row.place, channelId: row.channel} : "unavailable";
	}

	return rows.map(({cells, name, unread, owner}) => {
		const {selection, maintenance, defaultServer} = cells;
		const selected = rowChannel(selection, selection.id ? channels.get(selection.id) : undefined);
		const unknown = unread || selection.assignment === "unknown";
		const chat = unknown || selection.assignment === "invalid" ? "unavailable" : verified(selected);
		const server = selection.assignment === "unset" ? defaultServer : selected.server;
		const aux = maintenance?.selection;
		const row = aux && maintenanceRow({...selected, server}, aux, aux.id ? channels.get(aux.id) : undefined);
		let destination: Route = row ? verified(row) : "missing";
		// An empty picker is known to be missing even while the regular channel is being checked.
		// Only a configured maintenance channel needs the regular lookup to establish its server.
		if (unknown || aux?.assignment === "invalid") { destination = "unavailable"; }
		if (aux?.id && (chat === "checking" || chat === "unavailable")) { destination = chat; }
		if (selected.incomplete) { destination = "missing"; }
		const skipped = Boolean(aux?.id && destination === "missing");
		return {name, owner, chat, maintenance: destination, skipped, off: selection.assignment === "off"};
	});
}

export function useNoticeRoutes(rows: ChannelRow[], requestChannels = false) {
	const {channels} = useLookups();
	const version = useSyncExternalStore(channels.subscribe, channels.getVersion);
	// A direct link to Templates can open before any Settings picker has mounted.
	const ids = requestChannels ? visibleChannels(rows) : "";
	useEffect(() => {
		if (ids) { for (const id of ids.split(",")) { channels.request(id); } }
	}, [channels, ids, version]);
	const targets = noticeTargets(rows, channels).filter(row => !row.off);
	const group = (host: boolean) => {
		const scope = targets.filter(row => (row.owner === null) === (host || rows.length === 1));
		return [summarize(scope, "chat"), summarize(scope, "maintenance")] as const;
	};
	return {host: group(true), instances: group(false), targets};
}
