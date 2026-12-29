import type {Ctl} from "@clusterio/ctl";
import {Command, CommandError, CommandTree} from "@clusterio/lib";
import {
	DiscordCommandReviewRequest, DiscordCommandsRequest, SaveDiscordCommandRequest, type Replace,
} from "../commandMessages.js";
import {MAX_COMMANDS, NAME_PATTERN, readCommand, type DiscordCommand} from "../discordCommands.js";
import {inputJson} from "./input.js";
import {applyOption, reviewed, show, writeOnce, type Builder} from "./review.js";

export const savedCommands = new CommandTree({name: "commands", description: "Saved Discord commands"});

function commandName(y: Builder) {
	y.positional("name", {type: "string", describe: "Command name, optionally starting with /"});
}

function commandKey(raw: string) {
	const name = raw.replace(/^\//, "");
	if (!new RegExp(NAME_PATTERN).test(name)) { throw new CommandError("Invalid command name"); }
	return name;
}

async function definition(name: string, file: string) {
	const raw = await inputJson(file);
	try {
		const command = raw && typeof raw === "object" && !Array.isArray(raw)
			? {enabled: false, allowDiscordAdmins: false, ...raw} : raw;
		return readCommand(name, command);
	} catch (error) {
		throw new CommandError(error instanceof Error ? error.message : "Invalid Discord command");
	}
}

interface Options {
	name: string;
	apply?: string;
	replace?: string;
}

// Carry the description and bot session from a refused save across CLI invocations. As on the dashboard,
// the controller compares both with Discord before replacing a command. A preview is never a grant.
function replacement({replace, apply}: Options): Replace {
	if (replace === undefined) { return false; }
	if (apply && typeof replace === "string" && replace.length <= 4096) {
		try {
			const data = JSON.parse(Buffer.from(replace, "base64url").toString("utf8"));
			if (data?.review === apply && typeof data.session === "string" && typeof data.taken === "string"
				&& typeof data.identity === "string" && /^[a-f0-9]{64}$/.test(data.identity)) {
				return {session: data.session, taken: data.taken, identity: data.identity};
			}
		} catch { /* A copied value may be incomplete. */ }
	}
	throw new CommandError("Use --replace only with the matching --apply review and the latest conflict value.");
}

async function edit(ctl: Ctl, args: Options, after: DiscordCommand | null) {
	const {name, apply} = args;
	const replace = replacement(args);
	const {session, applicationId, stored: before, count} = await ctl.send(new DiscordCommandReviewRequest(name));
	if (session === null) { throw new CommandError("The bot is connecting. Wait and review again."); }
	if (!before && !after) { throw new CommandError("Command not found"); }
	if (!before && count >= MAX_COMMANDS) {
		throw new CommandError(`Expected up to ${MAX_COMMANDS} commands.`);
	}
	const change = {
		action: after ? "commands save" : "commands delete", applicationId, session, name, before, after,
	};
	if (!reviewed(ctl, apply, change)) { return; }

	const result = await writeOnce("Check commands list and Discord", () => (
		ctl.send(new SaveDiscordCommandRequest(name, after, before, replace, session))
	));
	if (result.saved) {
		show(ctl, {applied: true, name, note: result.note});
		if (result.note) { process.exitCode = 1; }
	} else if ("taken" in result) {
		const {taken} = result;
		const details = {review: apply, session: result.session, taken, identity: result.identity};
		const conflict = Buffer.from(JSON.stringify(details)).toString("base64url");
		show(ctl, {
			applied: false, name, taken, replace: conflict,
			problem: "Check the existing Discord command and permissions before repeating with --replace.",
		});
		process.exitCode = 1;
	} else {
		const note = result.note ? ` ${result.note}` : "";
		throw new CommandError(`The command changed.${note} Check Discord and preview the saved command again.`);
	}
}

savedCommands.add(new Command({
	definition: ["list", "List all saved Discord command definitions"],
	handler: async (_, ctl: Ctl) => show(ctl, await ctl.send(new DiscordCommandsRequest())),
}));
savedCommands.add(new Command({
	definition: ["get <name>", "Read one definition in the format accepted by save", commandName],
	handler: async ({name}: Options, ctl: Ctl) => {
		const {stored: command} = await ctl.send(new DiscordCommandReviewRequest(commandKey(name)));
		if (!command) { throw new CommandError("Command not found"); }
		show(ctl, command);
	},
}));
savedCommands.add(new Command({
	definition: ["save <name> <file>", "Preview creating or updating a command without running it", y => {
		commandName(y);
		y.positional("file", {type: "string", describe: "One JSON command definition or - for stdin"});
		applyOption(y);
		y.option("replace", {type: "string", nargs: 1, describe: "Conflict value for a reviewed Discord replacement"});
	}],
	handler: async (args: Options & {file: string}, ctl: Ctl) => {
		const name = commandKey(args.name);
		await edit(ctl, {...args, name}, await definition(name, args.file));
	},
}));
savedCommands.add(new Command({
	definition: ["delete <name>", "Preview deleting one definition and its Discord command", y => {
		commandName(y);
		applyOption(y);
	}],
	handler: async (args: Options, ctl: Ctl) => edit(ctl, {...args, name: commandKey(args.name)}, null),
}));
