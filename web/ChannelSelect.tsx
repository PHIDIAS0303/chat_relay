import {CloseCircleOutlined, ExclamationCircleOutlined} from "@ant-design/icons";
import {Select, Tooltip, type SelectProps} from "antd";
import type {ChannelEntry} from "../index.js";
import {OFF_CHOICE, type RowChannel} from "../lib/places.js";
import {useLookups} from "./DiscordLookupContext.js";
import {channelLabel} from "./ChannelLabel.js";
import {useDiscordSearch, useLookup} from "./SelectById.js";

export interface ChannelIssue {
	status: "warning" | "error";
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

	const unavailable = !available || Boolean(chat && !chat.channel);

	return {options, shown, searchProps, unavailable, loading: row.loading || list?.state === "asking"};
}

function channelPlaceholder(row: RowChannel, issue?: ChannelIssue) {
	if (row.inherited && row.place) {
		return channelLabel(row.place.channelName, row.place.kind);
	}

	if (row.channel && issue && !row.place) {
		return "Unavailable";
	}

	return row.server === OFF_CHOICE ? "Off" : "Select channel";
}

interface ChannelSelectProps {
	row: RowChannel;
	name: string;
	disabled?: boolean;
	issue?: ChannelIssue;
	chat?: RowChannel;
	override?: boolean;
	onChange: (value: string | null) => void;
}

/** The two channel dropdowns share the list of usable channels on the row's server. */
export function ChannelSelect({name, disabled, row, issue, chat, override, onChange}: ChannelSelectProps) {
	const {options, shown, searchProps, unavailable, loading} = useChannelChoices(row, chat);
	const label = `${chat ? "Maintenance" : "Discord"} channel for ${name}`;
	const hiddenOverride = override && !shown && !loading;
	const clearOverride = !disabled && hiddenOverride;
	const placeholder = hiddenOverride ? "Unavailable override" : channelPlaceholder(row, issue);

	const select = <Select
		aria-label={label}
		allowClear={Boolean(chat)}
		{...searchProps}
		options={options}
		value={row.inherited ? undefined : shown}
		placeholder={placeholder}
		status={issue?.status}
		aria-invalid={issue?.status === "error"}
		aria-description={issue?.text}
		loading={loading}
		disabled={disabled || unavailable}
		onChange={(next?: string) => onChange(next ?? null)}
	/>;
	const detail = issue && row.channel && !row.place ? `Channel ${row.channel}. ${issue.text}` : issue?.text;

	return <div className="cr-channel-control">
		{select}
		{clearOverride && <Tooltip title="Clear maintenance override">
			<button type="button" className="cr-info" aria-label={`Clear maintenance override for ${name}`}
				onClick={() => onChange(null)}>
				<CloseCircleOutlined />
			</button>
		</Tooltip>}
		{issue && <Tooltip title={detail} trigger={["hover", "focus", "click"]}>
			<button type="button" className={`cr-info cr-${issue.status}`} aria-label={`${label}. ${detail}`}>
				<ExclamationCircleOutlined />
			</button>
		</Tooltip>}
	</div>;
}
