import {useState} from "react";
import {changedGroups, rebase, type CommandGroup} from "../lib/commandEdit.js";
import type {DiscordCommand} from "../lib/discordCommands.js";
import type {Draft} from "./CommandEditor.js";
import {existing, type Result, type useCommands} from "./useCommands.js";

// Without a stored version, compare against the blank form or the last version before deletion.
export type Edit = {
	name: string;
	draft: DiscordCommand;
	isNew: boolean;
	others: CommandGroup[];
	error?: string;
	notice?: string;
} & ({stored: DiscordCommand} | {stored: null, baseline: DiscordCommand});

export function begin(name: string, stored: DiscordCommand): Edit {
	return {name, stored, draft: stored, isNew: false, others: []};
}

export function create(guild: string): Edit {
	const blank = {
		enabled: false, description: "", run: "", parameters: [], servers: [], allServers: false,
		guild, allowDiscordAdmins: false, roles: [], people: [],
	};
	return {name: "", stored: null, baseline: blank, draft: blank, isNew: true, others: []};
}

export const base = (edit: Edit) => (edit.stored === null ? edit.baseline : edit.stored);
/** The controller compares every detail, and the page only what matters. */
export const SAVED_AGAIN = "Somebody saved this command again. Try once more.";
const taken = (name: string) => `/${name} exists already. Choose another name.`;

export function refused(edit: Edit, result: Exclude<Result, {kind: "saved"}>): Edit {
	if (result.kind === "cancelled") { return edit; }
	if (result.kind === "error") { return {...edit, error: result.error}; }
	const {stored, error} = result;
	if (edit.isNew) { return {...edit, error, notice: taken(edit.name)}; }
	const before = base(edit);
	if (!stored) { return {...edit, error, notice: undefined, stored, baseline: before}; }
	const theirs = changedGroups(before, stored);
	const others = [...new Set([...edit.others, ...theirs])];
	let notice = theirs.length ? undefined : SAVED_AGAIN;
	if (!edit.stored) { notice = `Somebody added /${edit.name} again. Check it before saving.`; }
	return {...begin(edit.name, stored), draft: rebase(before, edit.draft, stored), others, error, notice};
}

/** The full editor and the access dialog each own a draft and its comparison point. Submit returns only a success. */
export function useCommandDraft({save, commands, saving}: ReturnType<typeof useCommands>) {
	const [edit, set] = useState<Edit>();
	const dirty = Boolean(edit && ((edit.isNew && edit.name) || changedGroups(base(edit), edit.draft).length));
	const change = ({name, command}: Draft) => {
		if (!edit || saving) { return; }
		const notice = name === edit.name ? edit.notice : undefined;
		set({...edit, name, draft: command, error: undefined, notice});
	};
	const submit = async () => {
		if (!edit || saving) { return undefined; }
		if (edit.isNew && commands && existing(commands, edit.name)) {
			set({...edit, error: taken(edit.name)});
			return undefined;
		}
		const result = await save(edit);
		set(result.kind === "saved" ? undefined : refused(edit, result));
		return result.kind === "saved" ? result : undefined;
	};
	return {edit, set, dirty, change, submit};
}
