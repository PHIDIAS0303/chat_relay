import type {Choices} from "../lib/pluginSettings.js";
import {channelLabel} from "./ChannelLabel.js";
import type {noticeTargets, Route} from "./useNoticeRoutes.js";

type Targets = ReturnType<typeof noticeTargets>;
type Side = "regular" | "maintenance";

interface Props {
	label: string;
	choice: Choices[string];
	separate: boolean;
	targets: Targets;
	host: boolean;
}

function channel(side: Side, route: Route) {
	const name = side === "regular" ? "Regular" : "Maintenance";
	if (route === "missing") { return `No ${side} channel set`; }
	if (route === "checking") { return `Checking ${side} channel…`; }
	if (route === "unavailable") { return `Could not verify ${side} channel`; }
	return <>{name} <span>{route.guildName} / {channelLabel(route.channelName, route.kind)}</span></>;
}

function groupRoutes(targets: Targets, sides: Side[]) {
	const groups = new Map<string, {names: string[]; target: Targets[number]}>();
	for (const target of targets) {
		const key = target.off ? "off" : sides.map(side => {
			if (side === "maintenance" && target.skipped) { return "skipped"; }
			const route = target[side];
			return typeof route === "string" ? route : route.channelId;
		}).join("/");
		const group = groups.get(key);
		if (group) {
			group.names.push(target.name);
		} else {
			groups.set(key, {names: [target.name], target});
		}
	}
	return [...groups];
}

function destination(target: Targets[number], sides: Side[]) {
	if (target.off) { return "Routing off. Nothing will be sent."; }
	const skipped = sides.includes("maintenance") && target.skipped;
	if (sides.every(side => target[side] === "missing")) {
		return skipped ? "Maintenance channel skipped. Nothing will be sent." : "No channel set. Nothing will be sent.";
	}
	return sides.map(side => <div key={side} className="cr-delivery-route">
		{side === "maintenance" && skipped ? "Maintenance channel skipped" : channel(side, target[side])}
	</div>);
}

function breakdown({choice, separate, targets, host}: Props) {
	if (!choice.enabled) { return "Nothing will be sent."; }
	const scope = targets.filter(target => (target.owner === null) === host);
	if (!scope.length) { return "No instance routes to preview."; }
	const maintenance = separate && choice.maintenance;
	const sides: Side[] = [];
	if (!maintenance || choice.both) { sides.push("regular"); }
	if (maintenance) { sides.push("maintenance"); }
	return groupRoutes(scope, sides).map(([key, {names, target}]) => <div key={key} className="cr-delivery-line">
		<strong>{names.join(", ")}</strong>
		<div>{destination(target, sides)}</div>
	</div>);
}

export function NoticeDelivery(props: Props) {
	return <div className="cr-delivery" role="group" aria-label={`${props.label} after saving`}>
		<strong>After saving</strong>
		<div>{breakdown(props)}</div>
	</div>;
}
