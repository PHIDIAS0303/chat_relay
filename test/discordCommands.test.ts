import {PermissionError, ValidationError} from "@clusterio/lib";
import {afterEach, beforeEach, describe, expect, it, vi, type MockInstance} from "vitest";
import {DiscordBot} from "../discord/bot.js";
import type {CommandUse} from "../lib/commandDesk.js";
import {DiscordCommandsRequest, RunCommandRequest, SaveDiscordCommandRequest} from "../lib/commandMessages.js";
import {DISCORD_COMMANDS, type DiscordCommand} from "../lib/discordCommands.js";
import {controllerConfig, operator, startController} from "./controller.js";

/* Discord commands on the real controller half: who may save one, what Discord is told, and what a game gets. */

const guild = "100000000000000001";
const role = "200000000000000002";
const kick: DiscordCommand = {
	enabled: true,
	description: "Remove a player", run: "/kick {player}", servers: [1], guild, roles: [role], people: [],
};
const use: CommandUse = {
	name: "kick", server: null, userName: "Ada", values: {player: "Bob"},
	user: {guild, id: "300000000000000003", roles: [role], bot: false},
};

let publish: MockInstance<DiscordBot["updateCommands"]>;
beforeEach(() => { publish = vi.spyOn(DiscordBot.prototype, "updateCommands").mockResolvedValue(true); });
afterEach(() => { vi.restoreAllMocks(); });

async function setup(saved: Record<string, unknown> = {}) {
	const cluster = await startController({instances: [{id: 1}, {id: 2}], settings: {[DISCORD_COMMANDS]: saved}});
	const {call, controller, logger} = cluster;
	Object.assign(logger, {audit: vi.fn()});
	return {
		...cluster,
		save: (command: DiscordCommand | null, expected: DiscordCommand | null = null, name = "kick") => (
			call(new SaveDiscordCommandRequest(name, command, expected))
		),
		list: () => call(new DiscordCommandsRequest()),
		stored: () => controller.config.get(DISCORD_COMMANDS),
	};
}

describe("who may save a command", () => {
	const both = ["chat_relay.commands.manage", "core.instance.send_rcon"];

	it("is somebody who may also send commands to a game directly", () => {
		expect(() => SaveDiscordCommandRequest.permission(operator("ada", both) as never)).not.toThrow();
		for (const one of both) {
			const user = operator("eve", [one, "core.controller.update_config"]);
			expect(() => SaveDiscordCommandRequest.permission(user as never)).toThrow(PermissionError);
		}
	});

	it("is nobody through Clusterio's own settings", () => {
		const config = controllerConfig();
		expect(() => config.set(DISCORD_COMMANDS, {kick}, "control")).toThrow(/not accessible/);
		expect(() => config.setProp(DISCORD_COMMANDS, "kick", kick, "control")).toThrow(/not accessible/);
	});
});

describe("saving a command", () => {
	it("puts it in Discord and keeps it", async () => {
		const {save, list} = await setup();
		await save(kick);
		expect(publish.mock.calls).toEqual([[guild, [expect.objectContaining({name: "kick"})], []]]);
		expect(await list()).toEqual({kick});
	});

	it("keeps nothing that Discord refused", async () => {
		const {save, stored} = await setup();
		publish.mockRejectedValueOnce(new Error("Missing Access"));
		await expect(save(kick)).rejects.toThrow("Missing Access");
		publish.mockResolvedValueOnce(false);
		await expect(save(kick)).rejects.toThrow(/not connected/);
		expect(stored()).toEqual({});
	});

	it.each([
		["Lua with a value from Discord", {...kick, run: "/sc game.print({player})"}],
		["a server that does not exist", {...kick, servers: [9]}],
	])("refuses %s before Discord hears of it", async (_what, command) => {
		const {save, stored} = await setup();
		await expect(save(command)).rejects.toThrow(ValidationError);
		expect(publish).not.toHaveBeenCalled();
		expect(stored()).toEqual({});
	});

	it("does not overwrite what somebody else saved in the meantime", async () => {
		const {save, stored} = await setup();
		const results = await Promise.allSettled([save(kick), save({...kick, description: "Mine"})]);
		expect(results.map(({status}) => status)).toEqual(["fulfilled", "rejected"]);
		expect(stored()).toEqual({kick});
	});

	it("takes the command off the Discord server that it was on before", async () => {
		const {save} = await setup({kick});
		const other = "100000000000000009";
		await save({...kick, guild: other}, kick);
		expect(publish.mock.calls.map(([server, wanted, removed]) => [server, wanted.length, removed])).toEqual([
			[other, 1, []], [guild, 0, ["kick"]],
		]);
	});
});

describe("deleting a command", () => {
	it("stops it at once, even when Discord cannot be reached", async () => {
		const {save, stored} = await setup({kick});
		publish.mockResolvedValue(false);
		await expect(save(null, kick)).rejects.toThrow(/not connected/);
		expect(stored()).toEqual({});
		expect(await useKick()).toBe("This command is not available any more.");
	});
});

/** What somebody in Discord gets for the command, through the bot that the controller made. */
async function useKick() {
	const bot = publish.mock.contexts.at(-1) as unknown as {onCommand(command: CommandUse): Promise<string>};
	return bot.onCommand(use);
}

describe("using a saved command", () => {
	it("sends one line to the instance and answers with the reply", async () => {
		const {save, controller} = await setup();
		await save(kick);
		controller.sendTo.mockResolvedValue("Kicked.");
		expect(await useKick()).toBe("```\nKicked.\n```");
		expect(controller.sendTo.mock.calls).toEqual([[{instanceId: 1}, new RunCommandRequest("/kick Bob")]]);
	});
});

it("a command that a config file holds wrongly is ignored and named in the log once", async () => {
	const {list, logger} = await setup({kick, everyone: {...kick, roles: [guild]}});
	expect(await list()).toEqual({kick});
	await list();
	const about = logger.warn.mock.calls.filter(([text]) => String(text).includes("everyone"));
	expect(about).toHaveLength(1);
});
