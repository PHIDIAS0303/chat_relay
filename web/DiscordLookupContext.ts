import {createContext, useContext} from "react";
import type {ChannelCheckResult, ChannelListResult, InviteCheckResult, ServerListResult} from "../index.js";
import type {PeopleResult, RoleListResult} from "../lib/lookupMessages.js";
import type {LookupCache} from "../lib/lookups.js";

/** What the page has been told about the channels and invites in its fields. */
export interface Lookups {
	readonly channels: LookupCache<ChannelCheckResult>;
	readonly invites: LookupCache<InviteCheckResult>;
	/** The servers the bot is in, under the one key `ALL_SERVERS`. */
	readonly servers: LookupCache<ServerListResult>;
	/** The channels of a server that the bot can use, by the server's ID. */
	readonly serverChannels: LookupCache<ChannelListResult>;
	/** The roles of a server that can use a command, by the server's ID. */
	readonly roles: LookupCache<RoleListResult>;
	/** People on a server, by its ID, a slash, and the start of a username or the ID of a person. */
	readonly people: LookupCache<PeopleResult>;
}

export const ALL_SERVERS = "all";

/** Set by the page that holds the fields. */
export const LookupContext = createContext<Lookups | null>(null);

export function useLookups(): Lookups {
	const lookups = useContext(LookupContext);
	if (!lookups) { throw new Error("A channel or invite field needs a LookupContext around it"); }
	return lookups;
}
