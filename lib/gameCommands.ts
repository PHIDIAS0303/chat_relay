import {escapeString} from "@clusterio/lib";

// The commands that show text in the game. A patched save has our own commands (module/commands.lua), which take the
// text as a parameter, so Factorio never reads it as code. Without them the text has to be part of a Lua command.
// Clusterio takes a name that starts with /c for a script command, which an admin can turn off.

/** Show a line to every player. */
export const printCommand = (line: string, patched: boolean) => (
	patched ? `/relay-print ${line}` : `/sc game.print("${escapeString(line)}")`
);

/** Show a line to one player, and to nobody when they have left again. */
export const tellCommand = (player: string, text: string, patched: boolean) => (
	patched ? `/relay-tell ${JSON.stringify({player, text})}`
		: `/sc local player = game.get_player("${escapeString(player)}") ` +
			`if player and player.connected then player.print("${escapeString(text)}") end`
);
