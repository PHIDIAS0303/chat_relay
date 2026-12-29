import type {Choices} from "../lib/pluginSettings.js";
import {SIDE_NAMES, type Side} from "../lib/sides.js";
import {channelLabel} from "./ChannelLabel.js";
import type {noticeTargets, Route} from "./useNoticeRoutes.js";

export interface Delivery {
	choice: Choices[string];
	host?: boolean;
}

interface Props {
	deliveries: Delivery[];
	separate: boolean;
	targets: ReturnType<typeof noticeTargets>;
}

/** Host alerts use the default row. All other alerts follow the individual instances. */
function selectedSides(deliveries: Delivery[], separate: boolean) {
	const host = new Set<Side>();
	const instances = new Set<Side>();
	for (const delivery of deliveries) {
		const {enabled, maintenance, both} = delivery.choice;
		if (!enabled) { continue; }
		const sides = delivery.host ? host : instances;
		if (!separate || !maintenance || both) { sides.add("chat"); }
		if (separate && maintenance) { sides.add("maintenance"); }
	}
	return {host, instances};
}

function destinations({targets, separate, deliveries}: Props) {
	const {host, instances} = selectedSides(deliveries, separate);
	const channels = new Map<string, Exclude<Route, string>>();
	const missing = new Set<Side>();
	const problems = new Set<"off" | "skipped" | "checking" | "unavailable">();
	for (const target of targets) {
		const sides = target.owner === null ? host : instances;
		for (const side of sides) {
			const route = target[side];
			if (target.off) {
				problems.add("off");
			} else if (side === "maintenance" && target.skipped) {
				problems.add("skipped");
			} else if (route === "missing") {
				missing.add(side);
			} else if (typeof route === "string") {
				problems.add(route);
			} else {
				channels.set(route.channelId, route);
			}
		}
	}
	const noInstances = instances.size > 0 && !targets.some(target => target.owner !== null);
	return {channels, missing, problems, noInstances};
}

/** Summarize the edited notifications once. Turning a notice off already says everything in the row. */
export function NoticeDelivery(props: Props) {
	const {channels, missing, problems, noInstances} = destinations(props);
	const issues: string[] = [];
	if (noInstances) { issues.push("No instance routes to preview"); }
	const uncertain = problems.has("unavailable") || problems.has("checking");
	if (uncertain) {
		issues.push(problems.has("unavailable") ? "Could not verify all channels" : "Checking channels…");
	}
	if (problems.has("skipped")) {
		const alsoMissing = missing.delete("maintenance");
		issues.push(alsoMissing ? "Maintenance channel skipped or missing" : "Maintenance channel skipped");
	}
	if (missing.size === 2) {
		issues.push(channels.size || issues.length ? "Some channels missing" : "No channels set");
	} else {
		for (const side of missing) { issues.push(`${SIDE_NAMES[side]} channel missing`); }
	}
	if (problems.has("off")) { issues.push(channels.size || issues.length ? "Some routes off" : "Routing off"); }
	if (!channels.size && !issues.length) { return null; }
	const [first] = channels.values();
	const label = channels.size > 1 ? "Multiple channels" : first && channelLabel(first.channelName, first.kind);
	return <div className="cr-delivery" role="group" aria-label="Notification delivery">
		{label && <span>{label}</span>}
		{issues.length > 0 && <span className="cr-delivery-warning">
			{issues.join(" · ")}{!first && !uncertain && !noInstances && ". Nothing will be sent."}
		</span>}
	</div>;
}
