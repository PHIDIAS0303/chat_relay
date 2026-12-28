import type {DiscordCommand} from "./discordCommands.js";

const GROUPS = {
	description: ["description"], run: ["run"], parameters: ["parameters"], enabled: ["enabled"],
	access: ["guild", "allowDiscordAdmins", "roles", "people"], instances: ["servers", "allServers"],
} as const satisfies Record<string, readonly (keyof DiscordCommand)[]>;
export type CommandGroup = keyof typeof GROUPS;
type Forgotten = Exclude<keyof DiscordCommand, (typeof GROUPS)[CommandGroup][number]>;
true satisfies Forgotten extends never ? true : false;

// GROUPS is a closed object literal. Object.keys otherwise loses its key types.
const groups = Object.keys(GROUPS) as CommandGroup[];

/** Roles, people and instances are sets. Parameter order determines the arguments sent to Factorio. */
function comparable(command: DiscordCommand, key: keyof DiscordCommand) {
	if (key === "allowDiscordAdmins") { return command[key] === true; }
	if (key === "roles" || key === "people" || key === "servers") {
		return JSON.stringify([...new Set<string | number>(command[key])].sort());
	}
	return JSON.stringify(command[key]);
}

export function changedGroups(before: DiscordCommand, after: DiscordCommand): CommandGroup[] {
	return groups.filter(group => GROUPS[group].some(key => comparable(before, key) !== comparable(after, key)));
}

export function rebase(initial: DiscordCommand, draft: DiscordCommand, stored: DiscordCommand): DiscordCommand {
	const merged = {...stored};
	function copy<K extends keyof DiscordCommand>(key: K) { merged[key] = draft[key]; }
	for (const group of changedGroups(initial, draft)) { GROUPS[group].forEach(copy); }
	return merged;
}
