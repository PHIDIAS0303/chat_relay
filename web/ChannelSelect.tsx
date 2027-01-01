import {ExclamationCircleOutlined} from "@ant-design/icons";
import {Select, Tooltip, type SelectProps} from "antd";
import type {ChannelEntry} from "../index.js";
import {OFF_CHOICE, type RowChannel} from "../lib/places.js";
import {useLookups} from "./DiscordLookupContext.js";
import {channelLabel} from "./ChannelLabel.js";
import {clearOnDelete, useDiscordSearch, useLookup} from "./SelectById.js";

export interface ChannelIssue {
	status: "warning" | "error";
	label?: string;
	text: string;
}

type Options = NonNullable<SelectProps["options"]>;

/** The channels of a server as the dropdown lists them: under the name of their category. */
function channelOptions(channels: readonly ChannelEntry[]): Options {
	const options: Options = [];
	const groups = new Map<string, Options>();

	for (const {id, name, category, kind} of channels) {
		const option = {value: id, name, label: channelLabel(name, kind)};
		if (category === null) {
			options.push(option);
			continue;
		}

		let group = groups.get(category);
		if (!group) {
			group = [];
			groups.set(category, group);
			options.push({label: category, options: group});
		}
		group.push(option);
	}

	return options;
}

function useChannelChoices(row: RowChannel, chat?: RowChannel) {
	const {serverChannels} = useLookups();
	const server = row.server === OFF_CHOICE ? null : row.server;
	const list = useLookup(serverChannels, server);
	const available = list?.state === "answered" && list.result.listed;
	const listed = available ? list.result.channels : [];
	const exclude = chat?.channel;
	const {searchProps, match} = useDiscordSearch(listed);
	const options = channelOptions(listed.filter(channel => channel.id !== exclude));
	const inList = row.channel !== null && listed.some(channel => channel.id === row.channel);
	// A channel that is not listed, such as a thread, is still shown by its name.
	if (row.channel !== null && !inList && row.place) {
		const {channelName, kind} = row.place;
		options.unshift({value: row.channel, name: channelName, label: channelLabel(channelName, kind)});
	}
	const shown = row.channel !== null && (inList || row.place) ? row.channel : undefined;
	if (match.kind === "channel" && match.place.guildId === row.server && match.id !== exclude && match.id !== shown) {
		const {channelName, kind} = match.place;
		options.unshift({value: match.id, name: channelName, label: channelLabel(channelName, kind)});
	}
	const unavailable = !available || Boolean(chat?.incomplete);
	return {options, shown, searchProps, unavailable, loading: row.loading || list?.state === "asking"};
}

function channelPlaceholder(row: RowChannel, hiddenOverride: boolean, issue?: ChannelIssue, uncheckedLabel?: string) {
	if (row.inherited && row.place) { return channelLabel(row.place.channelName, row.place.kind); }
	if (row.server === OFF_CHOICE && (!hiddenOverride || uncheckedLabel)) { return "Off"; }
	const unavailable = hiddenOverride || (row.channel && issue && !row.place);
	const text = issue?.label ?? uncheckedLabel ?? (unavailable ? "Unavailable channel" : "Select channel");
	return <span className="cr-channel-state">{text}</span>;
}

interface ChannelSelectProps {
	row: RowChannel;
	name: string;
	disabled?: boolean;
	issue?: ChannelIssue;
	uncheckedLabel?: string;
	chat?: RowChannel;
	override?: boolean;
	onChange: (value: string | null) => void;
}

/** The two channel dropdowns share the list of usable channels on the row's server. */
export function ChannelSelect(props: ChannelSelectProps) {
	const {name, disabled, row, issue, chat, override, uncheckedLabel, onChange} = props;
	const {options, shown, searchProps, unavailable, loading} = useChannelChoices(row, chat);
	const label = `${chat ? "Maintenance" : "Discord"} channel for ${name}`;
	const hiddenOverride = Boolean(override && !shown && !loading);
	const value = hiddenOverride ? "unavailable" : shown;
	const editable = override && !disabled;
	const placeholder = channelPlaceholder(row, hiddenOverride, issue, uncheckedLabel);

	const select = <Select
		aria-label={label}
		{...searchProps}
		showSearch={uncheckedLabel === undefined}
		options={options}
		value={row.inherited ? undefined : value}
		allowClear={editable}
		labelRender={hiddenOverride ? () => placeholder : undefined}
		onInputKeyDown={editable ? clearOnDelete(() => onChange(null)) : undefined}
		open={unavailable ? false : undefined}
		placeholder={placeholder}
		status={issue?.status}
		aria-invalid={issue?.status === "error"}
		aria-description={issue?.text}
		loading={loading}
		disabled={disabled || (unavailable && !hiddenOverride)}
		onChange={(next?: string) => onChange(next ?? null)}
	/>;
	const detail = issue && row.channel && !row.place ? `Channel ${row.channel}. ${issue.text}` : issue?.text;
	return <div className="cr-channel-control" data-maintenance={Boolean(chat) || undefined}>
		{select}
		{issue && <Tooltip title={detail} trigger={["hover", "focus", "click"]}>
			<button type="button" className={`cr-info cr-${issue.status}`} aria-label={`${label}. ${detail}`}>
				<ExclamationCircleOutlined />
			</button>
		</Tooltip>}
	</div>;
}
