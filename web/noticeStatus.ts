import {SIDE_NAMES, type Side} from "../lib/sides.js";
import type {NoticeTarget} from "./noticeChoices.js";

export interface TemplateStatus {
	icon: "on" | "off" | "warning" | "checking";
	label: string;
	description: string;
}

export function status(icon: TemplateStatus["icon"], label: string, detail?: string): TemplateStatus {
	return {icon, label, description: detail ? `${label} · ${detail}` : label};
}

/** Settings shows a short label. Templates also needs the names of the affected instances. */
export function channelStatus(targets: readonly NoticeTarget[], side: Side) {
	const name = SIDE_NAMES[side];
	const words = name.toLowerCase();
	const routes = targets.map(target => target[side]);
	const isSkipped = (target: NoticeTarget) => side === "maintenance" && target.skipped;
	const skipped = targets.filter(isSkipped);
	const warning = skipped.length ? `Maintenance channel skipped for ${skipped.map(t => t.name).join(", ")}` : "";
	const missing = targets.filter(target => target[side] === "missing" && !isSkipped(target));
	const gaps = [warning, missing.length ? `No ${words} channel for ${missing.map(t => t.name).join(", ")}` : ""]
		.filter(Boolean);
	const off = !targets.length;
	const unavailable = routes.includes("unavailable");
	const checking = routes.includes("checking");
	const issues = [
		off && "All instances are off",
		unavailable && `Check ${words} channel access`,
		checking && "Checking channels…",
		...gaps,
	].filter((text): text is string => Boolean(text));
	return {name, routes, warning, off, gaps, checking, unavailable, issues, detail: issues.join(" · ")};
}

export function deliveryStatus(
	checks: readonly ReturnType<typeof channelStatus>[], canAskBot: boolean,
): TemplateStatus {
	if (!checks.length) { return status("off", "Off"); }
	const details = [...new Set(checks.map(check => check.detail).filter(Boolean))].join(" · ");
	if (checks.every(check => check.off)) { return status("off", "Off", details); }
	// An empty picker is known locally. Other channels will never finish checking without permission.
	const gaps = checks.flatMap(check => check.gaps);
	if (gaps.length) { return status("warning", "Needs a channel", canAskBot ? details : gaps.join(" · ")); }
	if (!canAskBot) { return status("warning", "Check access", "Cannot verify Discord channels"); }
	if (checks.some(check => check.unavailable)) {
		return {icon: "warning", label: "Check access", description: details};
	}
	if (checks.some(check => check.checking)) { return status("checking", "Checking channels…"); }
	return status("on", "On", checks.map(check => check.name).join(" and "));
}
