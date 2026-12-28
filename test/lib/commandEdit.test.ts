import {expect, it} from "vitest";
import type {DiscordCommand} from "../../lib/discordCommands.js";
import {changedGroups, rebase, type CommandGroup} from "../../lib/commandEdit.js";

const initial: DiscordCommand = {
	enabled: true, allServers: false, description: "List", run: "/list", servers: [1, 2],
	guild: "100000000000000001", roles: ["200000000000000001", "200000000000000002"],
	people: ["300000000000000001", "300000000000000002"],
	parameters: [
		{name: "one", type: "text", description: ""},
		{name: "two", type: "text", description: ""},
	],
};
const mine = {description: "My list"};
const revoked = {roles: [], enabled: false, servers: [2]};
const role = {roles: [...initial.roles, "200000000000000003"]};
const person = {people: [...initial.people, "300000000000000003"]};
const parameters = [...initial.parameters].reverse();
type Change = Partial<DiscordCommand>;
const cases: [string, Change, Change, Change, CommandGroup[]][] = [
	["untouched follows storage", {}, revoked, revoked, []],
	["an absent admin grant means off", {allowDiscordAdmins: false}, revoked, revoked, []],
	["admins belong with the rest of access", {allowDiscordAdmins: true}, {roles: []},
		{allowDiscordAdmins: true}, ["access"]],
	["a description keeps a revocation", mine, revoked, {...mine, ...revoked}, ["description"]],
	["a role off and back on is unchanged", {roles: [...initial.roles].reverse()}, revoked, revoked, []],
	["an instance off and back on is unchanged", {servers: [2, 1]}, revoked, revoked, []],
	["an unchanged person can be removed", {people: [...initial.people].reverse()}, {people: []}, {people: []}, []],
	["a new role stays with its guild", role, {guild: "100000000000000002", roles: []}, role, ["access"]],
	["a new person keeps the whole access group", person, {roles: []}, person, ["access"]],
	["identical edits agree", mine, mine, mine, ["description"]],
	["a switch is separate from all at once", {allServers: true}, revoked,
		{allServers: true, enabled: false, roles: []}, ["instances"]],
	["parameter order matters", {parameters}, {parameters: []}, {parameters}, ["parameters"]],
];

it.each(cases)("%s", (_label, edit, other, result, groups) => {
	const draft = {...initial, ...edit};
	const stored = Object.freeze({...initial, ...other});
	expect(rebase(initial, draft, stored)).toEqual({...initial, ...result});
	expect(changedGroups(initial, draft)).toEqual(groups);
});

it("an unrelated edit never restores administrator access after revocation", () => {
	const old = {...initial, allowDiscordAdmins: true};
	const stored = {...initial, allowDiscordAdmins: false};
	expect(rebase(old, {...old, ...mine}, stored)).toEqual({...stored, ...mine});
});

it("two refusals keep only the local edit", () => {
	const stored = {...initial, ...revoked};
	const next = {...stored, run: "/new", roles: initial.roles};
	const draft = rebase(initial, {...initial, ...mine}, stored);
	expect(rebase(stored, draft, next)).toEqual({...next, ...mine});
});
