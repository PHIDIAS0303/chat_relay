import {NOTICE_KINDS, NOTICES, type NoticeKind, type PluginTemplateNotice} from "../index.js";
import {descriptor} from "../lib/events/catalog.js";
import {choices, disabled, initialChoices, PLUGIN_NOTIFICATIONS, withDefaults} from "../lib/pluginSettings.js";
import {DETECT_TRANSFERS} from "../lib/settings.js";
import {TEMPLATE_KINDS} from "../lib/templates.js";
import {destinations, noticeChoice, sharedChannels, type Pair} from "./noticeChoices.js";
import type {ChannelRow} from "./useChannelRouting.js";
import {useNoticeRoutes} from "./useNoticeRoutes.js";
import type {RelaySettings} from "./useRelaySettings.js";

export interface TemplateRouting {
	rows: ChannelRow[];
	separate: boolean;
	canAskBot: boolean;
	canReadInstances: boolean;
}

export interface TemplateStatus {
	icon: "on" | "off" | "warning" | "checking";
	label: string;
	description: string;
}

function status(icon: TemplateStatus["icon"], label: string, detail?: string): TemplateStatus {
	return {icon, label, description: detail ? `${label} · ${detail}` : label};
}

/** Read only the current draft. The test dialog still sends to the saved channels. */
export function useTemplateStatus(settings: RelaySettings, events: PluginTemplateNotice[], routing: TemplateRouting,
	active: boolean, pluginsReady: boolean) {
	const {rows, separate, canAskBot, canReadInstances} = routing;
	const routes = useNoticeRoutes(rows, active && canAskBot);
	const result = new Map<string, TemplateStatus>();
	const off = status("off", "Off");

	function delivery(pair: Pair, host = false): TemplateStatus {
		const selected = (host ? routes.host : routes.instances).filter((_, i) => pair[i]);
		if (!selected.length) { return off; }
		if (!host && !canReadInstances) { return status("warning", "Check access", "Instance routes are hidden"); }
		if (!host && rows.length === 1) { return status("warning", "No instance routes to preview"); }
		const checks = selected.map(side => side.status);
		const details = [...new Set(checks.map(check => check.detail).filter(Boolean))].join(" · ");
		if (checks.every(check => check.off)) { return status("off", "Off", details); }
		if (checks.some(check => check.missing)) { return status("warning", "Needs a channel", details); }
		if (!canAskBot) { return status("warning", "Check access", "Cannot verify Discord channels"); }
		if (checks.some(check => check.unavailable)) {
			return {icon: "warning", label: "Check access", description: details};
		}
		if (checks.some(check => check.checking)) { return status("checking", "Checking channels…"); }
		return status("on", "On", selected.map(side => side.name).join(" and "));
	}

	const selected = (notice: typeof NOTICES[NoticeKind]) => (
		destinations(noticeChoice(settings.get, notice), separate)
	);
	for (const kind of NOTICE_KINDS) {
		const notice = NOTICES[kind];
		result.set(kind, delivery(selected(notice), notice === NOTICES.HOST));
	}
	const join = selected(NOTICES.JOIN);
	const leave = selected(NOTICES.LEAVE);
	const shared = sharedChannels(routes.targets, join, leave);
	function paired(instances: keyof typeof shared) {
		if (settings.get(null, DETECT_TRANSFERS) === false) {
			return status("off", "Off", "Transfer and reconnect detection is off");
		}
		if (!join.some(Boolean) || !leave.some(Boolean)) {
			return status("off", "Off", "Requires both joins and leaves");
		}
		const route = delivery([join[0] || leave[0], join[1] || leave[1]]);
		if (route.icon !== "on") { return route; }
		if (shared[instances]) { return status("on", "On", "Only in channels that receive both joins and leaves"); }
		const where = instances === "same" ? "on the same instance" : "across different instances";
		return status("warning", "Needs a shared channel", `Use a common channel for joins and leaves ${where}`);
	}
	for (const kind of TEMPLATE_KINDS) {
		const {binding} = descriptor(kind);
		if (binding.type === "chat") {
			result.set(kind, delivery([settings.get(null, binding.direction) !== false, false]));
		} else if (binding.type === "paired") {
			result.set(kind, paired(binding.instances));
		}
	}
	const preferences = choices(settings.text(null, PLUGIN_NOTIFICATIONS));
	const current = withDefaults(preferences, initialChoices(events), separate);
	for (const {key, initial} of events) {
		const value = current[key] ?? disabled;
		if (!pluginsReady) {
			result.set(key, status("warning", "Plugin details unavailable"));
		} else if (!preferences[key] && initial?.enabled && !value.enabled) {
			result.set(key, status("off", "Off", "Waiting for a separate maintenance channel"));
		} else { result.set(key, delivery(destinations(value, separate))); }
	}
	return result;
}
