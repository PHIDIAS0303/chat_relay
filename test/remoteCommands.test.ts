import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import {Readable} from "node:stream";
import {Routes} from "discord.js";
import {expect, vi} from "vitest";
import {BotStatus} from "../lib/botStatus.js";
import {DiscordBot} from "../discord/bot.js";
import {DISCORD_COMMANDS, type DiscordCommand} from "../lib/discordCommands.js";
import {SaveDiscordCommandRequest} from "../lib/commandMessages.js";
import {CHECK_CHANNEL_PERMISSION, MANAGE_COMMANDS_PERMISSION} from "../lib/permissions.js";
import {CHAT, GUILD, OTHER} from "./controllerFixtures.js";
import {Reply} from "./discord/fakeDiscord.js";
import {it} from "./remoteCtl.js";

const ADMIN = [MANAGE_COMMANDS_PERMISSION, "core.instance.send_rcon"];
const ROLE = "444444444444444444";
const PERSON = "555555555555555555";
const definition: DiscordCommand = {
	enabled: true, guild: GUILD, description: "Reward a player", run: "/reward", servers: [1], allServers: false,
	parameters: [{name: "recipient", type: "player", description: "Player name"}], roles: [ROLE], people: [PERSON],
};
const route = Routes.applicationGuildCommands("42", GUILD);
const stored = {id: "7", name: "reward", description: definition.description, type: 1};

it("lists only usable channels, ordinary roles and matching people with the dashboard permissions", async (
	{start, discord, terminal},
) => {
	discord.answer("GET", Routes.userGuilds(), [{id: GUILD, name: "Factory"}]);
	discord.answer("GET", Routes.guildChannels(GUILD), [{id: CHAT, name: "chat", type: 0, position: 1}]);
	discord.answer("GET", Routes.guildActiveThreads(GUILD), {threads: [], members: []});
	discord.answer("GET", Routes.guildRoles(GUILD), [{id: GUILD}, {id: ROLE, name: "Mod"}, {id: OTHER, managed: true}]);
	discord.answer("GET", Routes.guildMembersSearch(GUILD), [
		{user: {id: PERSON, username: "ada"}}, {user: {id: OTHER, username: "adbot", bot: true}},
	]);
	const cluster = await start();
	const {run, user} = terminal(cluster, [CHECK_CHANNEL_PERMISSION]);
	expect(await run("discord", "servers")).toMatchObject({servers: [{id: GUILD, name: "Factory"}]});
	expect(await run("discord", "channels", GUILD)).toMatchObject({channels: [{id: CHAT, name: "chat"}]});
	await expect(run("discord", "roles", GUILD)).rejects.toThrow("Permission denied");
	user.permissions.add(MANAGE_COMMANDS_PERMISSION);
	expect(await run("discord", "roles", GUILD)).toMatchObject({roles: [{id: ROLE, name: "Mod"}]});
	expect(await run("discord", "people", GUILD, "ad")).toMatchObject({people: [{id: PERSON, username: "ada"}]});
	await expect(run("discord", "people", GUILD, " ")).rejects.toThrow(/username/i);
	await expect(run("discord", "channels", "123")).rejects.toThrow(/server ID/);
	discord.answer("GET", Routes.userGuilds(), new Error("unavailable"));
	await expect(run("discord", "servers")).rejects.toThrow(/unavailable/i);
	expect(discord.routes("POST")).toEqual([]);
});

it("creates, reads, edits and deletes one saved Discord command without executing it", async (
	{start, directory, terminal, discord},
) => {
	const file = join(directory, "reward.json");
	await writeFile(file, JSON.stringify(definition));
	const cluster = await start();
	const {run} = terminal(cluster, ADMIN);
	const save = ["commands", "save", "reward", file];
	const get = ["commands", "get", "reward"];
	const {review} = await run(...save);
	expect(await run("commands", "list")).toEqual({});
	expect(discord.routes("POST")).toEqual([]);
	discord.answer("GET", route, []);
	discord.answer("POST", route, stored);
	expect(await run(...save, "--apply", review)).toMatchObject({applied: true, name: "reward"});
	expect(discord.requests.filter(r => r.method === "POST")).toMatchObject([{
		route, body: {name: "reward", description: definition.description, options: [{name: "recipient"}]},
	}]);
	expect(cluster.controller.sendTo).not.toHaveBeenCalled();

	const second = await cluster.restart();
	const ctl = terminal(second, ADMIN);
	expect(await ctl.run(...get)).toEqual(definition);
	const disabled = {...definition, enabled: false, roles: []};
	const stdin = vi.spyOn(process, "stdin", "get").mockImplementation(() => (
		Readable.from([JSON.stringify(disabled)]) as NodeJS.ReadStream & {fd: 0}
	));
	const edit = ["commands", "save", "reward", "-"];
	await ctl.run(...edit, "--apply", (await ctl.run(...edit)).review);
	stdin.mockRestore();
	expect(await ctl.run("commands", "list")).toEqual({reward: disabled});
	expect(discord.routes("POST")).toEqual([route]);

	const remove = ["commands", "delete", "reward"];
	const preview = await ctl.run(...remove);
	expect(discord.routes("DELETE")).toEqual([]);
	const target = Routes.applicationGuildCommand("42", GUILD, stored.id);
	discord.answer("GET", route, [stored, {...stored, id: "8", name: "keep"}]);
	discord.answer("DELETE", target, new Reply(204));
	expect(await ctl.run(...remove, "--apply", preview.review)).toMatchObject({applied: true});
	expect(discord.routes("DELETE")).toEqual([target]);
	expect(await ctl.run("commands", "list")).toEqual({});
	await expect(ctl.run(...get)).rejects.toThrow(/not found/i);
	expect(second.controller.sendTo).not.toHaveBeenCalled();
});

it("requires explicit replacement of exactly the reviewed Discord conflict", async (
	{start, directory, terminal, discord},
) => {
	const file = join(directory, "one.json");
	await writeFile(file, JSON.stringify(definition));
	const {run} = terminal(await start(), ADMIN);
	const save = ["commands", "save", "reward", file];
	const {review} = await run(...save);
	const apply = [...save, "--apply", review];
	discord.answer("GET", route, [{...stored, description: "Existing reward"}]);
	const result = await run<{replace: string}>(...apply);
	expect(process.exitCode).toBe(1);
	expect(result).toMatchObject({applied: false, taken: "Existing reward", replace: expect.any(String)});
	await expect(run(...apply, "--replace", "invalid")).rejects.toThrow(/replace/i);
	expect(await run("commands", "list")).toEqual({});
	discord.answer("GET", route, [{...stored, description: "Changed on Discord"}]);
	const changed = await run<{replace: string}>(...apply, "--replace", result.replace);
	expect(changed).toMatchObject({applied: false, taken: "Changed on Discord"});
	expect(discord.routes("POST")).toEqual([]);
	discord.answer("POST", route, stored);
	expect(await run(...apply, "--replace", changed.replace)).toMatchObject({applied: true});
	expect(discord.routes("POST")).toEqual([route]);
});

it("validates command syntax, grants, write permission and the exact input of the review", async (
	{start, directory, terminal, discord},
) => {
	const file = join(directory, "one.json");
	const {run, send, user} = terminal(await start(), [MANAGE_COMMANDS_PERMISSION]);
	const save = ["commands", "save", "reward", file];
	for (const input of ["{", ...[{run: "no slash"}, {roles: [GUILD]}, {run: "/c game.print(1)"}, {x: true}]
		.map(change => JSON.stringify({...definition, ...change}))]) {
		await writeFile(file, input);
		await expect(run(...save)).rejects.toThrow();
	}
	expect(send.mock.calls.some(([message]) => message instanceof SaveDiscordCommandRequest)).toBe(false);
	await writeFile(file, JSON.stringify(definition));
	const {review} = await run(...save);
	await expect(run(...save, "--apply", review)).rejects.toThrow("Permission denied");
	user.permissions.add("core.instance.send_rcon");
	await writeFile(file, JSON.stringify({...definition, roles: []}));
	await expect(run(...save, "--apply", review)).rejects.toThrow(/review/i);
	expect(discord.routes("POST")).toEqual([]);
});

it("distinguishes a local command deletion from a failed Discord update", async (
	{start, directory, terminal, discord},
) => {
	const file = join(directory, "reward.json");
	await writeFile(file, JSON.stringify(definition));
	const {run} = terminal(await start(), ADMIN);
	const save = ["commands", "save", "reward", file];
	discord.answer("GET", route, []);
	discord.answer("POST", route, stored);
	await run(...save, "--apply", (await run(...save)).review);
	const remove = ["commands", "delete", "reward"];
	const {review} = await run(...remove);
	discord.answer("GET", route, [stored]);
	const target = Routes.applicationGuildCommand("42", GUILD, stored.id);
	discord.answer("DELETE", target, new Error("unavailable"));
	expect(await run(...remove, "--apply", review)).toMatchObject({
		applied: true, note: expect.stringContaining("/reward"),
	});
	expect(process.exitCode).toBe(1);
	expect(await run("commands", "list")).toEqual({});
	expect(discord.routes("DELETE")).toEqual([target]);
	await expect(run(...remove, "--apply", review)).rejects.toThrow(/not found/i);
});

it.for(["before apply", "while applying"])("refuses to delete a command if the bot changed %s", async (
	timing, {start, terminal, discord},
) => {
	const {run, send} = terminal(await start({[DISCORD_COMMANDS]: {reward: definition}}), ADMIN);
	const remove = ["commands", "delete", "reward"];
	const {review} = await run(...remove);
	const changeBot = () => vi.spyOn(DiscordBot.prototype, "commandSession", "get").mockReturnValue("new session");
	if (timing === "before apply") {
		changeBot();
	} else {
		const handle = send.getMockImplementation()!;
		send.mockImplementation(request => {
			if (request instanceof SaveDiscordCommandRequest) { changeBot(); }
			return handle(request);
		});
	}
	discord.answer("GET", route, [stored]);
	discord.answer("DELETE", Routes.applicationGuildCommand("42", GUILD, stored.id), new Reply(204));
	await expect(run(...remove, "--apply", review)).rejects.toThrow(/changed|review/i);
	expect(await run("commands", "get", "reward")).toEqual(definition);
	expect(discord.routes("DELETE")).toEqual([]);
});

it.for(["delete", "move"])("leaves another tool's changed Discord registration alone on %s", async (
	operation, {start, terminal, directory, discord},
) => {
	const {run} = terminal(await start({[DISCORD_COMMANDS]: {reward: definition}}), ADMIN);
	const file = join(directory, "move.json");
	const edit = operation === "move" ? ["commands", "save", "reward", file] : ["commands", "delete", "reward"];
	const moved = {...definition, guild: OTHER};
	await writeFile(file, JSON.stringify(moved));
	const destination = Routes.applicationGuildCommands("42", OTHER);
	discord.answer("GET", destination, []);
	discord.answer("POST", destination, stored);
	const {review} = await run(...edit);
	discord.answer("GET", route, [{...stored, description: "Another tool"}]);
	discord.answer("DELETE", Routes.applicationGuildCommand("42", GUILD, stored.id), new Reply(204));
	const result = await run(...edit, "--apply", review);
	expect(discord.routes("DELETE")).toEqual([]);
	expect(result).toMatchObject({applied: true, note: expect.stringContaining("/reward")});
	expect(process.exitCode).toBe(1);
	expect(await run("commands", "list")).toEqual(operation === "move" ? {reward: moved} : {});
});

it("accepts a slash to address a command that would otherwise be parsed as an option", async (
	{start, terminal, directory, discord},
) => {
	const {run} = terminal(await start(), ADMIN);
	const file = join(directory, "help.json");
	await writeFile(file, JSON.stringify(definition));
	const save = ["commands", "save", "/--help", file];
	const created = {...stored, name: "--help"};
	discord.answer("GET", route, []);
	discord.answer("POST", route, created);
	await run(...save, "--apply", (await run(...save)).review);
	expect(await run("commands", "get", "/--help")).toEqual(definition);
	expect(await run("commands", "delete", "/--help")).toMatchObject({name: "--help", before: definition});
	await expect(run("commands", "get", "//--help")).rejects.toThrow(/name/i);
});

it("respects an immediate disable during Discord lookup, even with an approved replacement", async (
	{start, terminal, discord, directory},
) => {
	const cluster = await start({[DISCORD_COMMANDS]: {reward: definition}});
	const {run} = terminal(cluster, ADMIN);
	const file = join(directory, "move.json");
	await writeFile(file, JSON.stringify({...definition, guild: OTHER}));
	const save = ["commands", "save", "reward", file];
	const target = Routes.applicationGuildCommands("42", OTHER);
	const taken = {...stored, description: "Another tool"};
	discord.answer("GET", target, [taken]);
	const apply = [...save, "--apply", (await run(...save)).review];
	const {replace} = await run<{replace: string}>(...apply);
	const off = {...definition, enabled: false};
	discord.answerOnce("GET", target, () => {
		cluster.controller.config.set(DISCORD_COMMANDS, {reward: off});
		return [taken];
	});
	discord.answer("POST", target, stored);
	await expect(run(...apply, "--replace", replace)).rejects.toThrow(/changed/i);
	expect(await run("commands", "get", "reward")).toEqual(off);
	expect(discord.routes("POST")).toEqual([]);
	expect(discord.routes("DELETE")).toEqual([]);
});

it.for(["move", "edit"])("does not overwrite another tool during recovery from a concurrent %s", async (
	operation, {start, terminal, discord, directory},
) => {
	const cluster = await start({[DISCORD_COMMANDS]: {reward: definition}});
	const {run} = terminal(cluster, ADMIN);
	const file = join(directory, "changed.json");
	const guild = operation === "move" ? OTHER : GUILD;
	await writeFile(file, JSON.stringify({...definition, guild, description: "Updated reward"}));
	const save = ["commands", "save", "reward", file];
	const target = Routes.applicationGuildCommands("42", guild);
	const external = {...stored, description: "Another tool", id: "999"};
	discord.answerOnce("GET", target, operation === "move" ? [] : [stored]);
	discord.answer("GET", target, [external]);
	const off = {...definition, enabled: false};
	discord.answerOnce("POST", target, () => {
		cluster.controller.config.set(DISCORD_COMMANDS, {reward: off});
		return {...stored, description: "Updated reward"};
	});
	discord.answer("POST", target, stored);
	discord.answer("DELETE", Routes.applicationGuildCommand("42", guild, external.id), new Reply(204));
	await expect(run(...save, "--apply", (await run(...save)).review)).rejects.toThrow(/changed/i);
	expect(await run("commands", "get", "reward")).toEqual(off);
	expect(discord.routes("DELETE")).toEqual([]);
	expect(discord.routes("POST")).toEqual([target]);
});

it("keeps saved commands readable but prevents reviews during a bot change", async ({start, terminal, discord}) => {
	const {run} = terminal(await start({[DISCORD_COMMANDS]: {reward: definition}}), ADMIN);
	vi.spyOn(DiscordBot.prototype, "status", "get").mockReturnValue(new BotStatus("connecting", null, null));
	expect(await run("commands", "get", "reward")).toEqual(definition);
	await expect(run("commands", "delete", "reward")).rejects.toThrow(/connect/i);
	expect(discord.routes("DELETE")).toEqual([]);
});
