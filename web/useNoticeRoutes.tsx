import {useSyncExternalStore} from "react";
import {maintenanceRow, rowChannel, type RowChannel} from "../lib/places.js";
import {SIDE_NAMES, type Side} from "../lib/sides.js";
import {channelLabel} from "./ChannelLabel.js";
import {useLookups, type Lookups} from "./DiscordLookupContext.js";
import type {ChannelRow} from "./useChannelRouting.js";

export type Route = (NonNullable<RowChannel["place"]> & {channelId: string}) | "missing" | "checking" | "unavailable";
type Target = ReturnType<typeof noticeTargets>[number];

function summarize(targets: Target[], side: Side) {
	const name = SIDE_NAMES[side];
	const words = name.toLowerCase();
	const routes = targets.map(target => target[side]);
	const isSkipped = (target: Target) => side === "maintenance" && target.skipped;
	const skipped = targets.filter(isSkipped);
	const warning = skipped.length ? `Maintenance channel skipped for ${skipped.map(t => t.name).join(", ")}` : "";
	if (routes.length && routes.every(route => route === "missing")) {
		const label = warning ? "Channel skipped" : "No Channel Selected";
		return {name, label, empty: true, problem: warning, hint: undefined};
	}
	const active = routes.filter(route => typeof route !== "string");
	const first = active[0];
	const multiple = active.some(place => place.channelId !== first.channelId);
	const single = first ? channelLabel(first.channelName, first.kind) : name;
	const label = multiple ? "Multiple channels" : single;
	const missing = targets.filter(target => target[side] === "missing" && !isSkipped(target));
	function problem() {
		if (!targets.length) { return "All instances are off"; }
		if (routes.includes("checking")) { return "Checking channels…"; }
		if (routes.includes("unavailable")) { return `Check ${words} channel access`; }
		const unset = missing.length ? `No ${words} channel for ${missing.map(t => t.name).join(", ")}` : "";
		return [warning, unset].filter(Boolean).join(" · ");
	}
	const hint = <><strong>{name}</strong>{targets.map((target, i) => {
		if (isSkipped(target)) { return <div key={i}>{target.name} · Channel skipped</div>; }
		const route = routes[i];
		const text = typeof route === "string" ? route : channelLabel(route.channelName, route.kind);
		return <div key={i}>{target.name} · {text === "missing" ? "No channel" : text}</div>;
	})}</>;
	return {label, name, hint, problem: problem(), empty: false};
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
		const invalid = unread || ["incomplete", "invalid", "unknown"].includes(selection.assignment);
		const chat = invalid ? "unavailable" : verified(selected);
		const server = selection.assignment === "unset" ? defaultServer : selected.server;
		const aux = maintenance?.selection;
		const row = aux && maintenanceRow({...selected, server}, aux, aux.id ? channels.get(aux.id) : undefined);
		let destination: Route = row ? verified(row) : "missing";
		if (chat === "checking") { destination = "checking"; }
		if (chat === "unavailable" || aux?.assignment === "invalid") { destination = "unavailable"; }
		const skipped = Boolean(aux?.id && destination === "missing");
		return {name, owner, chat, maintenance: destination, skipped, off: selection.assignment === "off"};
	});
}

export function useNoticeRoutes(rows: ChannelRow[]) {
	const {channels} = useLookups();
	useSyncExternalStore(channels.subscribe, channels.getVersion);
	const targets = noticeTargets(rows, channels).filter(row => !row.off);
	const group = (host: boolean) => {
		const scope = targets.filter(row => (row.owner === null) === (host || rows.length === 1));
		return [summarize(scope, "chat"), summarize(scope, "maintenance")] as const;
	};
	return {host: group(true), instances: group(false)};
}
