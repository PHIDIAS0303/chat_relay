import type {DiscordCommand} from "../lib/discordCommands.js";

export type Access = Pick<DiscordCommand, "guild" | "roles" | "people">;
export const accessOf = ({guild, roles, people}: Access): Access => ({guild, roles, people});
const instancesOf = ({servers, allServers}: DiscordCommand) => ({servers, allServers});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Keep local edits, taking untouched groups from storage. Never combine grants from different guilds. */
export function mergeCommand(initial: DiscordCommand, draft: DiscordCommand, stored: DiscordCommand) {
	const changed: string[] = [];
	const replaced: string[] = [];
	function choose<T>(label: string, before: T, mine: T, theirs: T): T {
		const edited = !same(before, mine);
		if (!same(before, theirs)) {
			changed.push(label);
			if (edited && !same(mine, theirs)) { replaced.push(label); }
		}
		return edited ? mine : theirs;
	}
	const command = {
		...stored,
		description: choose("the description", initial.description, draft.description, stored.description),
		run: choose("the Factorio command", initial.run, draft.run, stored.run),
		parameters: choose("the parameters", initial.parameters, draft.parameters, stored.parameters),
		...choose("who can use it", accessOf(initial), accessOf(draft), accessOf(stored)),
		...choose("the instances", instancesOf(initial), instancesOf(draft), instancesOf(stored)),
		enabled: choose("the on/off setting", initial.enabled, draft.enabled, stored.enabled),
	};
	return {command, changed, replaced};
}
