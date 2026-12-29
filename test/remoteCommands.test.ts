import {readFile, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {Readable} from "node:stream";
import {Routes} from "discord.js";
import {expect, vi} from "vitest";
import {BotStatus} from "../lib/botStatus.js";
import {registration} from "../discord/commands.js";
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
	allowDiscordAdmins: false,
	enabled: true, guild: GUILD, description: "Reward a player", run: "/reward", servers: [1], allServers: false,
	parameters: [{name: "recipient", type: "player", description: "Player name"}], roles: [ROLE], people: [PERSON],
};
const route = Routes.applicationGuildCommands("42", GUILD);
const stored = {id: "7", type: 1, ...registration("reward", definition, new Map())};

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

it("previews the CLI guide's /online example disabled and without an audience", async (
	{start, directory, terminal, discord},
) => {
	const guide = await readFile(new URL("../docs/remote-administration.md", import.meta.url), "utf8");
	const example = guide.match(/```json\r?\n([^]*?)```/);
	expect.assert(example);
	const file = join(directory, "online.json");
	await writeFile(file, example[1]);
	const {run} = terminal(await start(), ADMIN);
	expect(await run("commands", "save", "online", file)).toMatchObject({
		applied: false, after: {enabled: false, allowDiscordAdmins: false, roles: [], people: []},
	});
	expect(await run("commands", "list")).toEqual({});
	expect(discord.routes("POST")).toEqual([]);
});

it("defaults a CLI command to off and requires a new review for a Discord administrator grant", async (
	{start, directory, terminal, discord},
) => {
	const file = join(directory, "default.json");
	const {run} = terminal(await start(), ADMIN);
	const save = ["commands", "save", "reward", file];
	const blank = {...definition, enabled: undefined, allowDiscordAdmins: undefined};
	await writeFile(file, JSON.stringify(blank));
	const preview = await run<{review: string, after: DiscordCommand}>(...save);
	expect(preview.after).toEqual({...definition, enabled: false, allowDiscordAdmins: false});
	await writeFile(file, JSON.stringify({...blank, allowDiscordAdmins: true}));
	await expect(run(...save, "--apply", preview.review)).rejects.toThrow(/review/i);
	expect(await run("commands", "list")).toEqual({});
	expect(discord.routes("POST")).toEqual([]);
});

it("creates, reads, edits and deletes one saved Discord command without executing it", async (
	{start, directory, terminal, discord},
) => {
	const file = join(directory, "reward.json");
	const permitted = {...definition, allowDiscordAdmins: true};
	await writeFile(file, JSON.stringify(permitted));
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
	expect(await ctl.run(...get)).toEqual(permitted);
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
	discord.answer("GET", route, []);
	await expect(run(...apply, "--replace", changed.replace)).rejects.toThrow(/changed|review/i);
	expect(discord.routes("POST")).toEqual([]);
	discord.answer("GET", route, [{...stored, description: "Changed on Discord"}]);
	const approved = Routes.applicationGuildCommand("42", GUILD, stored.id);
	discord.answer("PATCH", approved, stored);
	expect(await run(...apply, "--replace", changed.replace)).toMatchObject({applied: true});
	expect(discord.routes("PATCH")).toEqual([approved]);
	expect(discord.routes("POST")).toEqual([]);
	expect(discord.requests.at(-1)?.body).toMatchObject({default_member_permissions: "0"});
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

it.for(["delete", "move"].flatMap(operation => ["CLI", "dashboard"].map(client => ({client, operation}))))(
	"leaves another tool's changed Discord registration alone on $client $operation", async (
		{client, operation}, {start, terminal, directory, discord},
	) => {
		const {run, send} = terminal(await start({[DISCORD_COMMANDS]: {reward: definition}}), ADMIN);
		const file = join(directory, "move.json");
		const edit = operation === "move" ? ["commands", "save", "reward", file] : ["commands", "delete", "reward"];
		const moved = {...definition, guild: OTHER};
		await writeFile(file, JSON.stringify(moved));
		const destination = Routes.applicationGuildCommands("42", OTHER);
		discord.answer("GET", destination, []);
		discord.answer("POST", destination, stored);
		discord.answer("GET", route, [{...stored, description: "Another tool"}]);
		discord.answer("DELETE", Routes.applicationGuildCommand("42", GUILD, stored.id), new Reply(204));
		const note = expect.stringContaining("/reward");
		if (client === "CLI") {
			const {review} = await run(...edit);
			const result = await run(...edit, "--apply", review);
			expect(result).toMatchObject({applied: true, note});
			expect(process.exitCode).toBe(1);
		} else {
			const value = operation === "move" ? moved : null;
			const result = await send(new SaveDiscordCommandRequest("reward", value, definition, false));
			expect(result).toMatchObject({saved: true, note});
		}
		expect(discord.routes("DELETE")).toEqual([]);
		expect(await run("commands", "list")).toEqual(operation === "move" ? {reward: moved} : {});
	},
);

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

const clients = ["dashboard", "CLI"];
const races = clients.flatMap(client => ["move", "edit"].flatMap(operation => (
	["none", "description", "id", "version", "no receipt"].map(replaced => ({client, operation, replaced}))
)));
it.for(races)(
	"restores only the listing it sent after a stale $client $operation (changed $replaced)", async (
		{client, operation, replaced}, {start, terminal, discord, directory},
	) => {
		const cluster = await start({[DISCORD_COMMANDS]: {reward: definition}});
		const {run, send} = terminal(cluster, ADMIN);
		const file = join(directory, "changed.json");
		const guild = operation === "move" ? OTHER : GUILD;
		const published = {...stored, version: "10", description: "Updated reward"};
		const draft = {...definition, guild, description: published.description};
		await writeFile(file, JSON.stringify(draft));
		const save = ["commands", "save", "reward", file];
		const target = Routes.applicationGuildCommands("42", guild);
		discord.answerOnce("GET", target, operation === "move" ? [] : [stored]);
		const changed = replaced !== "none";
		const live = changed && replaced !== "no receipt" ? {...published, [replaced]: "999"} : published;
		discord.answer("GET", target, [live]);
		const off = {...definition, enabled: false};
		const edited = Routes.applicationGuildCommand("42", guild, stored.id);
		const move = operation === "move";
		discord.answerOnce(move ? "POST" : "PATCH", move ? target : edited, () => {
			cluster.controller.config.set(DISCORD_COMMANDS, {reward: off});
			return replaced === "no receipt" ? {...published, version: undefined} : published;
		});
		discord.answer("POST", target, stored);
		const remove = Routes.applicationGuildCommand("42", guild, live.id);
		discord.answer("PATCH", remove, stored);
		discord.answer("DELETE", remove, new Reply(204));
		if (client === "dashboard") {
			const result = await send(new SaveDiscordCommandRequest("reward", draft, definition, false));
			expect(result).toEqual({
				saved: false, stored: off, ...changed && {note: expect.stringContaining("unsaved edit to /reward")},
			});
		} else {
			const warning = changed
				? /changed\. Discord may still show your unsaved edit to \/reward/ : /changed\. Check Discord/;
			await expect(run(...save, "--apply", (await run(...save)).review)).rejects.toThrow(warning);
		}
		expect(await run("commands", "get", "reward")).toEqual(off);
		expect(discord.routes("POST")).toEqual(move ? [target] : []);
		expect(discord.routes("DELETE")).toEqual(!changed && move ? [remove] : []);
		const patches = changed ? [edited] : [edited, edited];
		expect(discord.routes("PATCH")).toEqual(move ? [] : patches);
		if (!changed && operation === "edit") {
			expect(discord.requests.at(-1)?.body).toMatchObject({description: definition.description});
		}
	},
);

it("does not transfer a dashboard confirmation to a replacement with the same description", async (
	{start, terminal, discord},
) => {
	const {send, run} = terminal(await start(), ADMIN);
	const request = (replace: SaveDiscordCommandRequest["replace"]) => (
		send(new SaveDiscordCommandRequest("reward", definition, null, replace))
	);
	discord.answer("GET", route, [stored]);
	const review = await request(false) as Exclude<SaveDiscordCommandRequest["replace"], false>;
	const {session, taken, identity} = review;
	expect(review).toMatchObject({saved: false, taken: stored.description, identity: expect.any(String)});
	discord.answer("GET", route, [{...stored, id: "8"}]);
	const changed = await request({session, taken, identity});
	expect(changed).toMatchObject({saved: false, taken, identity: expect.any(String)});
	expect(changed).not.toMatchObject({identity});
	expect(discord.routes("POST")).toEqual([]);
	expect(discord.routes("PATCH")).toEqual([]);
	expect(await run("commands", "list")).toEqual({});
});

it("never recreates a reviewed command by name if the approved Discord ID disappears", async (
	{start, terminal, discord},
) => {
	const {send, run} = terminal(await start(), ADMIN);
	const request = (replace: SaveDiscordCommandRequest["replace"]) => (
		send(new SaveDiscordCommandRequest("reward", definition, null, replace))
	);
	discord.answer("GET", route, [stored]);
	const {session, taken, identity} = await request(false) as Exclude<SaveDiscordCommandRequest["replace"], false>;
	const approved = Routes.applicationGuildCommand("42", GUILD, stored.id);
	discord.answer("PATCH", approved, new Reply(404, {code: 10063, message: "Unknown Application Command"}));
	discord.answer("POST", route, {...stored, id: "333"});
	await expect(request({session, taken, identity})).rejects.toThrow();
	expect(discord.routes("PATCH")).toEqual([approved]);
	expect(discord.routes("POST")).toEqual([]);
	expect(await run("commands", "list")).toEqual({});
});

it.for([false, true])("does not delete a recreated command in a second cleanup (first failed %s)", async (
	failed, {start, terminal, discord},
) => {
	const {run, send} = terminal(await start({[DISCORD_COMMANDS]: {reward: definition}}), ADMIN);
	const draft = {...definition, description: "New wording"};
	const published = {...stored, version: "10", description: draft.description};
	const updated = Routes.applicationGuildCommand("42", GUILD, stored.id);
	const recreated = {...stored, id: "333"};
	discord.answerOnce("GET", route, [stored]);
	if (!failed) { discord.answerOnce("GET", route, [published]); }
	discord.answer("GET", route, [recreated]);
	let deletion: Promise<unknown> | undefined;
	const applying = () => {
		deletion = send(new SaveDiscordCommandRequest("reward", null, definition, false));
		return published;
	};
	discord.answer("PATCH", updated, applying);
	discord.answer("POST", route, applying);
	discord.answer("DELETE", updated, new Reply(204));
	discord.answer("DELETE", Routes.applicationGuildCommand("42", GUILD, recreated.id), new Reply(204));
	const result = await send(new SaveDiscordCommandRequest("reward", draft, definition, false));
	expect(result).toMatchObject({saved: false, stored: null});
	expect(await deletion).toMatchObject({saved: true, note: failed ? expect.stringContaining("/reward") : null});
	expect(discord.routes("DELETE")).toEqual(failed ? [] : [updated]);
	expect(await run("commands", "list")).toEqual({});
});

it("warns about an approved external listing lost during a stale move", async ({start, terminal, discord}) => {
	const cluster = await start({[DISCORD_COMMANDS]: {reward: definition}});
	const {send, run} = terminal(cluster, ADMIN);
	const draft = {...definition, guild: OTHER};
	const destination = Routes.applicationGuildCommands("42", OTHER);
	const approved = Routes.applicationGuildCommand("42", OTHER, stored.id);
	const request = (replace: SaveDiscordCommandRequest["replace"]) => (
		send(new SaveDiscordCommandRequest("reward", draft, definition, replace))
	);
	discord.answer("GET", destination, [{...stored, description: "Other tool"}]);
	const {session, taken, identity} = await request(false) as Exclude<SaveDiscordCommandRequest["replace"], false>;
	const off = {...definition, enabled: false};
	const published = {...stored, version: "10"};
	const disable = () => {
		cluster.controller.config.set(DISCORD_COMMANDS, {reward: off});
		discord.answer("GET", destination, [published]);
		return published;
	};
	discord.answer("PATCH", approved, disable);
	discord.answer("POST", destination, disable);
	discord.answer("DELETE", approved, new Reply(204));
	expect(await request({session, taken, identity})).toMatchObject({
		saved: false, stored: off, note: expect.stringContaining("previous Discord listing"),
	});
	expect(await run("commands", "get", "reward")).toEqual(off);
	expect(discord.routes("DELETE")).toEqual([approved]);
});

it("keeps saved commands readable but prevents reviews during a bot change", async ({start, terminal, discord}) => {
	const {run} = terminal(await start({[DISCORD_COMMANDS]: {reward: definition}}), ADMIN);
	vi.spyOn(DiscordBot.prototype, "status", "get").mockReturnValue(new BotStatus("connecting", null, null));
	expect(await run("commands", "get", "reward")).toEqual(definition);
	await expect(run("commands", "delete", "reward")).rejects.toThrow(/connect/i);
	expect(discord.routes("DELETE")).toEqual([]);
});

it.for([{options: []}, {default_member_permissions: null}])(
	"keeps a same-named registration with different options or permissions (%j)", async (
		diff, {start, terminal, discord, directory},
	) => {
		const {run} = terminal(await start({[DISCORD_COMMANDS]: {reward: definition}}), ADMIN);
		const external = {...stored, ...diff};
		discord.answer("GET", route, [external]);
		discord.answer("DELETE", Routes.applicationGuildCommand("42", GUILD, stored.id), new Reply(204));
		const remove = ["commands", "delete", "reward"];
		const file = join(directory, "reward.json");
		await writeFile(file, JSON.stringify({...definition, description: "New reward"}));
		const save = ["commands", "save", "reward", file];
		discord.answer("POST", route, stored);
		const apply = [...save, "--apply", (await run(...save)).review];
		const conflict = await run<{replace: string}>(...apply);
		expect(conflict).toMatchObject({applied: false, taken: stored.description, replace: expect.any(String)});
		discord.answer("GET", route, [{...external, id: "9"}]);
		const changed = await run<{replace: string}>(...apply, "--replace", conflict.replace);
		expect(changed.replace).not.toEqual(conflict.replace);
		expect(discord.routes("POST")).toEqual([]);
		expect(await run(...remove, "--apply", (await run(...remove)).review)).toMatchObject({
			applied: true, note: expect.stringContaining("/reward"),
		});
		expect(discord.routes("DELETE")).toEqual([]);
	},
);
