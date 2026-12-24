import {changedGroups, type CommandGroup} from "../lib/commandEdit.js";
import {AccessDetails} from "./CommandAccess.js";
import {instanceName} from "./CommandEditor.js";
import type {Edit} from "./useCommandDraft.js";
import type {CommandServer} from "./useCommands.js";

const labels: Record<CommandGroup, string> = {
	description: "the description", run: "the Factorio command", parameters: "the parameters",
	enabled: "the on/off setting", access: "who can use it", instances: "the instances",
};
const list = new Intl.ListFormat("en");
const describe = (groups: CommandGroup[]) => list.format(groups.map(group => labels[group]));
export const changes = (groups: CommandGroup[]) => (
	groups.length ? `Somebody changed ${describe(groups)}. Check the changes before saving again.` : ""
);

export function CommandConflict({edit, servers}: {edit: Edit, servers: readonly CommandServer[]}) {
	const {name, stored, draft, error, notice, others} = edit;
	const deleted = !stored && !edit.isNew;
	const replaced = stored ? changedGroups(stored, draft).filter(group => others.includes(group)) : [];
	if (!error && !notice && !deleted && !others.length) { return null; }
	return <div role="alert" className="cr-command-problem">
		{error && <div>{error}</div>}
		{notice && <div>{notice}</div>}
		{deleted ? `Somebody deleted /${name}. Save to add it again, with the access shown here.` : changes(others)}
		{stored && replaced.length > 0 && <>
			<div>Saving will replace their version of {describe(replaced)}.</div>
			<div className="cr-command-stored">
				<b>Stored now</b>
				<div>{stored.enabled ? "On in Discord" : "Off in Discord"}</div>
				<AccessDetails command={stored} />
				<div>Instances · {stored.servers.map(id => instanceName(servers, id)).join(", ")}
					{stored.allServers && " · Allow all at once"}</div>
			</div>
		</>}
	</div>;
}
