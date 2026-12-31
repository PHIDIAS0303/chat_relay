import {Avatar, Select, Space, Typography} from "antd";
import {discordImageUrl, type ChannelPlace, type ServerEntry} from "../index.js";
import {OFF_CHOICE, type RowChannel} from "../lib/places.js";
import {ALL_SERVERS, useLookups} from "./DiscordLookupContext.js";
import {clearOnDelete, useDiscordSearch, useLookup} from "./SelectById.js";
import {channelLabel} from "./ChannelLabel.js";
import type {ChannelCellProps} from "./useChannelRouting.js";

const {Text} = Typography;

/** The address of a server's icon. */
const guildIconUrl = (guildId: string, icon: string | null) => discordImageUrl("icons", guildId, icon);

/** What Discord shows for a server without an icon: the first letter of each word of its name. */
function initials(name: string): string {
	return name.split(/\s+/).map(word => word.charAt(0)).join("").slice(0, 3);
}

/** The server, with its icon, and the channel in it when there is one to name. */
export function ServerBadge({place}: {place: ChannelPlace}) {
	const icon = guildIconUrl(place.guildId, place.guildIcon);

	return <Space size="small" align="center" wrap>
		<Avatar shape="square" size="small" src={icon} alt="" className="cr-server-icon">
			{initials(place.guildName)}
		</Avatar>
		<Text>{place.guildName}</Text>
		{place.channelName !== "" && <Text code>{channelLabel(place.channelName, place.kind)}</Text>}
	</Space>;
}

/** A server by its icon and name, as the dropdown lists it. */
export function ServerLabel({server, dimmed, showId}: {server: ServerEntry, dimmed?: boolean, showId?: boolean}) {
	const icon = dimmed ? "cr-server-icon cr-server-icon-inherited" : "cr-server-icon";

	return <span className="cr-server">
		<Avatar shape="square" size="small" src={guildIconUrl(server.id, server.icon)} alt="" className={icon}>
			{initials(server.name)}
		</Avatar>
		<span>{server.name}{showId && <small>{server.id}</small>}</span>
	</span>;
}

/**
 * The server a row's channel is in, chosen from the servers the bot is in. Choosing another
 * one empties the row's channel and its ID. "Off" is chosen here too, and clearing the
 * dropdown empties the row.
 */
export function ServerSelect({name, shared, disabled, onChoose, row}: Pick<
	ChannelCellProps, "name" | "shared" | "disabled" | "onChoose"
> & {row: RowChannel}) {
	const {servers} = useLookups();
	const list = useLookup(servers, ALL_SERVERS);
	const listed = list?.state === "answered" && list.result.listed ? list.result.servers : null;

	// A server that is not listed, because Discord was not asked, is still shown by its name.
	const known = [...listed ?? []];
	if (row.place && !known.some(server => server.id === row.place?.guildId)) {
		known.push({id: row.place.guildId, name: row.place.guildName, icon: row.place.guildIcon});
	}
	const inherited = row.inherited ? known.find(server => server.id === row.server) : undefined;
	const placeholder = servers.allowed ? "Server name or ID" : "Not checked";
	const {searchProps, match} = useDiscordSearch(known);
	const found = match.kind === "channel" ? match : null;

	return <Select
		aria-label={`Discord server for ${name}`}
		allowClear={!row.inherited}
		onInputKeyDown={row.server && !row.inherited ? clearOnDelete(() => onChoose(null, null)) : undefined}
		{...searchProps}
		options={[
			...found ? [{value: found.id, label: <ServerBadge place={found.place} />}] : [],
			...known.map(server => ({value: server.id, name: server.name, label: <ServerLabel server={server} />})),
			...shared ? [] : [{value: OFF_CHOICE, name: "Off", label: "Off"}],
		]}
		value={row.inherited ? undefined : row.server ?? undefined}
		placeholder={inherited ? <ServerLabel server={inherited} dimmed /> : placeholder}
		title="Search by server name, server ID or channel ID"
		loading={row.loading || list?.state === "asking"}
		disabled={disabled || listed === null}
		onChange={(next?: string) => {
			if (next === undefined) {
				onChoose(null, null);
			} else if (next === OFF_CHOICE) {
				onChoose(OFF_CHOICE, null);
			} else if (found && next === found.id) {
				onChoose(found.id, found.place.guildId, found.place.guildId !== row.server);
			} else if (next !== row.server) {
				onChoose(null, next);
			}
		}}
	/>;
}
