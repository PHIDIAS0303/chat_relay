import {useEffect, useState} from "react";
import type {ChannelCheckResult, ChannelPlace} from "../index.js";
import type {Lookup} from "../lib/lookups.js";
import {maintenanceRow, rowChannel, type RowChannel, type Selection} from "../lib/places.js";
import {useLookups} from "./DiscordLookupContext.js";
import {useLookup} from "./SelectById.js";
import {ChannelSelect, type ChannelIssue} from "./ChannelSelect.js";
import {ServerSelect} from "./ServerSelect.js";
import type {ChannelCellProps} from "./useChannelRouting.js";

export const captions = {
	unset: "No channel",
	incomplete: "Choose a channel",
	unknown: "Inherited",
	inherited: "Inherited",
	invalid: "Invalid channel",
	off: "Off",
	channel: "Custom",
};

/** The assignment is known from config even when its Discord name cannot be checked. */
function assignmentLabel({assignment}: Selection) {
	return assignment === "channel" ? "Configured" : captions[assignment];
}

/** Retain names during an outage. Only the dropdowns see these, never validation or delivery. */
function useDisplayPlace(row: RowChannel): RowChannel {
	const [known, setKnown] = useState<{id: string, place: ChannelPlace}>();
	const {channel, place} = row;
	useEffect(() => {
		if (channel && place) { setKnown({id: channel, place}); }
	}, [channel, place]);
	if (!place && channel && known?.id === channel && (!row.server || row.server === known.place.guildId)) {
		return {...row, place: known.place, server: known.place.guildId};
	}
	return row;
}

function channelIssue(invalid: boolean, lookup?: Lookup<ChannelCheckResult>): ChannelIssue | undefined {
	if (invalid) { return {status: "error", text: "Invalid channel ID."}; }
	if (!lookup || lookup.state === "asking" || lookup.state === "denied") { return undefined; }
	if (lookup.state === "failed" || lookup.result.verdict === "unchecked") {
		return {status: "warning", text: "Couldn’t verify this channel. Access will be checked again automatically."};
	}
	if (lookup.result.verdict === "refused") {
		const {problems, brief} = lookup.result;
		return {status: "error", text: problems.join(" ") || brief || "The bot cannot use this channel."};
	}
	return undefined;
}

export function ChannelCells(props: ChannelCellProps) {
	const {channels} = useLookups();
	const {assignment, id} = props.selection;
	const lookup = useLookup(channels, id);
	const selected = rowChannel(props.selection, lookup);
	const useServer = assignment === "unset" && Boolean(props.defaultServer);
	const row = useDisplayPlace(useServer
		? {...selected, server: props.defaultServer, inherited: !props.shared} : selected);
	// A deleted regular channel may have no Discord metadata. Recover the server from
	// a verified maintenance assignment and include it in the pending change review.
	const recover = props.shared && !row.server && !props.defaultServer;
	const maintenance = useLookup(channels, recover ? props.maintenance?.selection.id ?? null : null);
	const verified = maintenance?.state === "answered" && maintenance.result.verdict === "ok";
	const server = row.server ?? props.defaultServer ?? (verified ? maintenance.result.place?.guildId : null);
	const issue = channelIssue(assignment === "invalid", lookup)
		?? (row.incomplete ? {status: "warning" as const, text: "Select a channel to save."} : undefined);
	return <>
		<td><span>Discord server</span><ServerSelect {...props} row={row} /></td>
		<td>
			<span>Channel</span>
			<ChannelSelect name={props.name} disabled={props.disabled} row={row} issue={issue}
				uncheckedLabel={channels.allowed ? undefined : assignmentLabel(props.selection)}
				override={props.selection.setting.kind === "channel"}
				onChange={value => (value ? props.onChoose(value, row.server) : props.clearChannel(server ?? null))} />
		</td>
		{props.maintenance && <MaintenanceCell {...props.maintenance} chat={row}
			name={props.name} disabled={props.disabled} />}
	</>;
}

type MaintenanceProps = NonNullable<ChannelCellProps["maintenance"]>
	& Pick<ChannelCellProps, "name" | "disabled"> & {chat: RowChannel};

function MaintenanceCell({selection, chat, name, disabled, onChange}: MaintenanceProps) {
	const {channels} = useLookups();
	const lookup = useLookup(channels, chat.server && chat.server !== "off" ? selection.id : null);
	const row = useDisplayPlace(maintenanceRow(chat, selection, lookup));
	const own = selection.setting.kind !== "unset";
	let issue = channelIssue(selection.assignment === "invalid", lookup);
	if (selection.id !== null && selection.id === chat.channel) {
		issue ??= {
			status: "warning",
			text: own
				? "Maintenance alerts are skipped when both channels match. Clear this field or choose another channel."
				: "The inherited maintenance channel matches regular chat. Choose another channel to receive alerts.",
		};
		// A failed lookup changes the warning, but the two configured IDs still match.
		issue.label = "Same as regular";
	} else if (!issue && chat.server && chat.server !== "off" && !row.channel && own) {
		const place = lookup?.state === "answered" && lookup.result.place;
		let text = "Choose a separate maintenance channel on this server. Otherwise these alerts are skipped.";
		if (place && place.guildId !== chat.server) {
			text = `#${place.channelName} belongs to ${place.guildName}. Clear the override or choose a channel here.`;
		}
		issue = {status: "warning", text};
	}
	return <td>
		<span>Maintenance channel</span>
		<ChannelSelect name={name} disabled={disabled} row={row} issue={issue} chat={chat}
			uncheckedLabel={channels.allowed ? undefined : assignmentLabel(selection)}
			override={own} onChange={onChange} />
	</td>;
}
