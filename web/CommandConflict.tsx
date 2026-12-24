import type {DiscordCommand} from "../lib/discordCommands.js";
import {AccessDetails} from "./CommandAccess.js";
import {instanceName} from "./CommandEditor.js";
import type {CommandServer} from "./useCommands.js";

const list = new Intl.ListFormat("en", {style: "long", type: "conjunction"});

export function CommandConflict({stored, changed, replaced, servers}: {
	stored: DiscordCommand, changed: string[], replaced: string[], servers: readonly CommandServer[],
}) {
	return <>
		Somebody changed {list.format(changed)}. Check the changes before saving again.
		{replaced.length > 0 && <>
			<div>Saving will replace their version of {list.format(replaced)}.</div>
			<b>Stored now</b>
			<div>{stored.enabled ? "On in Discord" : "Off in Discord"}</div>
			<AccessDetails command={stored} />
			<div>Instances · {stored.servers.map(id => instanceName(servers, id)).join(", ")}
				{stored.allServers && " · Allow all at once"}</div>
		</>}
	</>;
}
