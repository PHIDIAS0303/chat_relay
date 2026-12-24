import {describe, expect, it} from "vitest";
import {printCommand, tellCommand} from "../../lib/gameCommands.js";

// Would run code if it left the string of a Lua command.
const hostile = '") game.players[1].admin = true --\n/sc x';

describe("a save with our commands", () => {
	it("gets a line for one player as data on a single line", () => {
		const command = tellCommand(hostile, hostile, true);
		expect(command).not.toContain("\n");
		expect(JSON.parse(command.replace("/relay-tell ", ""))).toEqual({player: hostile, text: hostile});
	});

	it("does not need Clusterio's script commands", () => {
		for (const command of [printCommand("hi", true), tellCommand("Ada", "hi", true)]) {
			expect(command).not.toMatch(/^\/(?:c|sc|mc|editor|measured-command|silent-command)/);
		}
	});
});

it("keeps text inside a Lua string on a save without our commands", () => {
	expect(printCommand(hostile, false)).toBe('/sc game.print("\\") game.players[1].admin = true --\\n/sc x")');
});
