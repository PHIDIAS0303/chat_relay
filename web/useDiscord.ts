import {useCallback, useContext, useEffect, useMemo, useRef, useState} from "react";
import {ControlContext} from "@clusterio/web_ui";
import {
	BotStatus, BotStatusRequest, CheckChannelRequest, CheckInviteRequest, ListChannelsRequest, ListServersRequest,
	type ChannelCheckResult, type ChannelListResult, type InviteCheckResult, type ServerListResult,
} from "../index.js";
import {LookupCache, type Lookup} from "../lib/lookups.js";
import {FindPeopleRequest, ListRolesRequest, type PeopleResult, type RoleListResult} from "../lib/lookupMessages.js";
import type {Lookups} from "./DiscordLookupContext.js";
import type {ChannelRow} from "./useChannelRouting.js";

function clearLookups(lookups: Lookups) {
	lookups.channels.clear();
	lookups.invites.clear();
	lookups.servers.clear();
	lookups.serverChannels.clear();
	lookups.roles.clear();
	lookups.people.clear();
}

function connectionOf(bot: BotStatus | null) {
	return bot ? `${bot.state}/${bot.userId ?? bot.name ?? ""}` : null;
}

export function visibleChannels(rows: readonly ChannelRow[]) {
	const channelIds = new Set<string>();
	for (const row of rows) {
		const {selection, maintenance, defaultServer} = row.cells;
		if (row.unread) { continue; }
		if (selection.id) {
			channelIds.add(selection.id);
		} else if (!defaultServer || selection.assignment !== "unset") { continue; }
		if (maintenance?.selection.id) { channelIds.add(maintenance.selection.id); }
	}
	return [...channelIds].sort().join(",");
}

function listUnavailable(entry: Lookup<{listed: boolean}>) {
	return entry.state === "failed" || (entry.state === "answered" && !entry.result.listed);
}

/** One non-overlapping pass per visible dashboard. Never probe past search terms or hidden routes. */
function useChannelHealth(lookups: Lookups, ids: string | null, refreshBot: () => void) {
	useEffect(() => {
		if (ids === null) { return undefined; }
		const interval = 60_000;
		let last = Date.now();
		let active = true;
		let running = false;
		const check = async () => {
			if (document.hidden || running) { return; }
			running = true;
			last = Date.now();
			try {
				refreshBot();
				lookups.servers.invalidateWhere(listUnavailable);
				lookups.serverChannels.invalidateWhere(listUnavailable);
				lookups.roles.invalidateWhere(listUnavailable);
				lookups.people.invalidateWhere(listUnavailable);
				if (!ids) { return; }
				for (const id of ids.split(",")) {
					if (!active || document.hidden) { break; }
					await lookups.channels.refresh(id);
				}
			} finally {
				running = false;
			}
		};
		const resume = () => {
			if (Date.now() - last >= interval) { void check(); }
		};
		const timer = window.setInterval(check, interval);
		document.addEventListener("visibilitychange", resume);
		return () => {
			active = false;
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", resume);
		};
	}, [lookups, ids, refreshBot]);
}

interface Status {
	bot: BotStatus | null;
	answered: boolean;
	failed: boolean;
}

const NO_ACCESS: Status = {bot: null, answered: true, failed: false};

/** Owns Discord status and shared lookup caches for one mounted dashboard. */
export function useDiscord(canAskBot: boolean, rows: readonly ChannelRow[]) {
	const control = useContext(ControlContext);
	const [status, setStatus] = useState<Status>({bot: null, answered: !canAskBot, failed: false});
	const latest = useRef(0);
	// Command roles and people use a different permission.
	const commands = useMemo(() => ({
		roles: new LookupCache<RoleListResult>(id => control.send(new ListRolesRequest(id))),
		people: new LookupCache<PeopleResult>(key => {
			const [server, ...text] = key.split("/");
			return control.send(new FindPeopleRequest(server, text.join("/")));
		}),
	}), [control]);

	// Changing access replaces both the answers and the destination of any late replies.
	const lookups = useMemo<Lookups>(() => ({
		...commands,
		channels: new LookupCache<ChannelCheckResult>(id => control.send(new CheckChannelRequest(id)), canAskBot),
		invites: new LookupCache<InviteCheckResult>(code => control.send(new CheckInviteRequest(code)), canAskBot),
		servers: new LookupCache<ServerListResult>(() => control.send(new ListServersRequest()), canAskBot),
		serverChannels: new LookupCache<ChannelListResult>(id => control.send(new ListChannelsRequest(id)), canAskBot),
	}), [control, commands, canAskBot]);

	// Pickers may refill the cache even when status checks fail. Invalidate before
	// showing a different bot, including recovery from an unknown (null) bot.
	const lastConnection = useRef<string | null | undefined>(undefined);
	const reportBot = useCallback((bot: BotStatus | null, failed = false) => {
		const connection = connectionOf(bot);
		if (lastConnection.current !== undefined && lastConnection.current !== connection) {
			clearLookups(lookups);
		}
		lastConnection.current = connection;
		setStatus({bot, answered: true, failed});
	}, [lookups]);

	// A refresh, token change or unmount supersedes any outstanding status request.
	const checkStatus = useCallback(async () => {
		if (!canAskBot) { return; }
		latest.current += 1;
		const request = latest.current;
		try {
			const bot = await control.send(new BotStatusRequest());
			if (request === latest.current) { reportBot(bot); }
		} catch {
			if (request === latest.current) { reportBot(null, true); }
		}
	}, [control, canAskBot, reportBot]);

	useEffect(() => {
		if (canAskBot) {
			void checkStatus();
		} else {
			lastConnection.current = undefined;
			setStatus(NO_ACCESS);
		}
		return () => { latest.current += 1; };
	}, [canAskBot, checkStatus]);

	useEffect(() => {
		if (status.bot?.state !== "connecting") { return undefined; }
		const timer = window.setTimeout(checkStatus, 1000);
		return () => window.clearTimeout(timer);
	}, [status.bot, checkStatus]);

	useChannelHealth(lookups, canAskBot ? visibleChannels(rows) : null, checkStatus);

	// A manual refresh also discovers new servers even if the bot identity hasn't changed.
	const refresh = () => {
		if (!canAskBot) { return; }
		setStatus(previous => ({...previous, answered: false}));
		clearLookups(lookups);
		void checkStatus();
	};

	const tokenStored = () => {
		latest.current += 1;
		if (canAskBot) {
			reportBot(new BotStatus("connecting", null, null));
		}
	};

	return {...(canAskBot ? status : NO_ACCESS), lookups, refresh, tokenStored};
}
