import {readFile, writeFile} from "node:fs/promises";
import {text} from "node:stream/consumers";
import * as lib from "@clusterio/lib";
import type {Ctl, CtlPluginContext} from "@clusterio/ctl";
import {AppEmojiNamesRequest, MAX_TOKEN_LENGTH, NAME_BATCH, cleanTokenInput} from "./index.js";
import {eventCommands} from "./lib/ctl/events.js";
import {isDiscordId} from "./lib/channels.js";
import {formatDoctor, IconDoctorRequest} from "./lib/iconReport.js";
import {TOKEN, batches, keyOf, valuesOf, type Edit, type Owner} from "./lib/settings.js";
import {PLUGIN_NOTIFICATIONS, type Choices} from "./lib/pluginSettings.js";
import {
	seedVersion, exportSettings, importedChoices, parseSeed, parseSettings, resolveOwner, type Seed,
} from "./lib/transfer.js";

export const commands = new lib.CommandTree({
	name: "chat-relay", alias: ["chat_relay"], description: "Chat Relay settings",
});
const icons = new lib.CommandTree({name: "icons", description: "Discord application icons"});
commands.add(icons);
commands.add(eventCommands);
icons.add(new lib.Command({
	definition: ["doctor", "Check catalog icons, bindings and Discord capacity", y => {
		y.option("instance", {type: "number", demandOption: true, describe: "Instance ID"});
		y.option("json", {type: "boolean", describe: "Print the full report as JSON"});
	}],
	handler: async ({instance, json}: {instance: number, json?: boolean}, ctl: Ctl) => {
		if (!Number.isSafeInteger(instance)) { throw new lib.CommandError("Expected a numeric instance ID"); }
		const report = await ctl.send(new IconDoctorRequest(instance));
		ctl.output.result(report, () => {
			process.stdout.write(`${json ? JSON.stringify(report) : formatDoctor(report)}\n`);
		});
		process.exitCode = report.exitCode;
	},
}));

icons.add(new lib.Command({
	definition: ["names", "Preview readable names for verified app emojis in one mod pack", y => {
		y.option("application", {type: "string", demandOption: true, describe: "Expected Discord application ID"});
		y.option("pack", {type: "number", demandOption: true, describe: "Mod pack ID"});
		y.option("restore", {type: "boolean", describe: "Revert previously migrated names to their original names"});
		y.option("apply", {type: "boolean", describe: "Apply the changes on Discord"});
	}],
	handler: async ({application, pack, restore = false, apply: execute = false}: {
		application: string; pack: number; restore?: boolean; apply?: boolean;
	}, ctl: Ctl) => {
		if (!isDiscordId(application) || !Number.isSafeInteger(pack)) {
			throw new lib.CommandError("Expected a Discord application ID and a numeric mod pack ID");
		}
		const changes = await ctl.send(new AppEmojiNamesRequest(application, pack, restore));
		if (execute) {
			// Yield the controller's writer between batches. Never replay a lost response.
			for (let i = 0; i < changes.length; i += NAME_BATCH) {
				await ctl.send(new AppEmojiNamesRequest(application, pack, restore, changes.slice(i, i + NAME_BATCH)));
			}
		}
		ctl.output.result({application, pack, restore, applied: execute, changes});
	},
}));

async function instances(ctl: Ctl) {
	const list = await ctl.send(new lib.InstanceDetailsListRequest());
	return list.filter(i => !i.isTemplate);
}

async function config(ctl: Ctl, owner: Owner) {
	return owner === null
		? ctl.send(new lib.ControllerConfigGetRequest())
		: ctl.send(new lib.InstanceConfigGetRequest(owner));
}

/** A seed changes only the plugin events that it mentions. `set` replaces them all, so it can also clear them. */
async function apply(ctl: Ctl, edits: Edit[], {dryRun = false, seed = false} = {}) {
	const pending: Edit[] = [];
	let events: Choices | undefined;
	for (const owner of new Set(edits.map(edit => edit.owner))) {
		const saved = new Map(valuesOf(owner, await config(ctl, owner)));
		for (const edit of edits) {
			if (edit.owner !== owner) { continue; }
			const current = saved.get(keyOf(owner, edit.field));
			if (seed && edit.field === PLUGIN_NOTIFICATIONS) {
				const patch = importedChoices(current, edit.value);
				if (!Object.keys(patch).length) { continue; }
				events = patch;
				pending.push(edit);
			} else if (current !== edit.value) { pending.push(edit); }
		}
	}
	if (!dryRun) {
		for (const [owner, fields] of batches(pending)) {
			if (owner === null) {
				// Clusterio sets only these events, so one that another admin saves meanwhile stays.
				const patch = events && {[PLUGIN_NOTIFICATIONS]: events};
				await ctl.send(new lib.ControllerConfigSetRequest({...fields, ...patch}));
			} else {
				await ctl.send(new lib.InstanceConfigSetRequest(owner, fields));
			}
		}
	}
	ctl.output.result({dryRun, changes: pending.map(({owner, field}) => keyOf(owner, field))});
}

commands.add(new lib.Command({
	definition: ["export [file]", "Export settings as JSON, omitting the bot token", y => {
		y.positional("file", {type: "string", describe: "New file, or - for stdout"});
	}],
	handler: async ({file}: {file?: string}, ctl: Ctl) => {
		const controller = exportSettings(null, await config(ctl, null));
		const seed: Seed = {version: seedVersion(controller), controller, instances: []};
		for (const {id, name} of await instances(ctl)) {
			seed.instances.push({id, name, settings: exportSettings(id, await config(ctl, id))});
		}
		const data = `${JSON.stringify(seed, null, 2)}\n`;
		if (file && file !== "-") {
			await writeFile(file, data, {flag: "wx", mode: 0o600});
			ctl.output.result({file, instances: seed.instances.length});
		} else {
			ctl.output.result(seed, () => { process.stdout.write(data); });
		}
	},
}));

async function input(file: string) {
	// yargs delivers the positional "-" as an empty string, but --file - is a literal dash.
	if (file === "-" || file === "") { return text(process.stdin); }
	try {
		return await readFile(file, "utf8");
	} catch {
		throw new lib.CommandError("Cannot read input file");
	}
}

commands.add(new lib.Command({
	definition: ["import <file>", "Apply a complete or partial Chat Relay JSON seed", y => {
		y.positional("file", {type: "string", describe: "JSON file or - for stdin"});
		y.option("dry-run", {type: "boolean", describe: "Show affected settings without applying them"});
	}],
	handler: async ({file, dryRun}: {file: string, dryRun?: boolean}, ctl: Ctl) => {
		let data: unknown;
		const raw = await input(file);
		try {
			data = JSON.parse(raw.replace(/^\uFEFF/, ""));
		} catch {
			throw new lib.CommandError("Invalid Chat Relay JSON");
		}
		const rows = data && typeof data === "object" && "instances" in data ? await instances(ctl) : [];
		await apply(ctl, parseSeed(data, rows), {dryRun, seed: true});
	},
}));

commands.add(new lib.Command({
	definition: ["set <field> <value>", "Set a controller or instance field without the chat_relay prefix", y => {
		y.positional("field", {type: "string", describe: "Setting name with hyphens or underscores"});
		y.positional("value", {type: "string", describe: "Text, channel ID, on, off or clear"});
		y.option("instance", {type: "string", describe: "Target instance name or ID"});
		y.option("dry-run", {type: "boolean", describe: "Show affected settings without applying them"});
	}],
	handler: async (args: {field: string, value: string, instance?: string, dryRun?: boolean}, ctl: Ctl) => {
		let owner: Owner = null;
		if (args.instance !== undefined) {
			const rows = await instances(ctl);
			owner = /^\d+$/.test(args.instance) ? resolveOwner(rows, undefined, Number(args.instance))
				: resolveOwner(rows, args.instance);
		}
		await apply(ctl, parseSettings(owner, {[args.field]: args.value}, true), {dryRun: args.dryRun});
	},
}));

commands.add(new lib.Command({
	definition: ["token", "Choose either --file to set the bot token or --clear to disconnect the bot", y => {
		y.option("file", {type: "string", nargs: 1, describe: "Token file, or - for stdin"});
		y.option("clear", {type: "boolean", describe: "Remove the saved bot token"});
	}],
	handler: async ({file, clear}: {file?: string, clear?: boolean}, ctl: Ctl) => {
		if (Boolean(file) === Boolean(clear)) { throw new lib.CommandError("Choose either --file or --clear"); }
		const token = file ? (await input(file)).trim() : "";
		if (file && (!token || token.length > MAX_TOKEN_LENGTH || cleanTokenInput(token) !== token)) {
			throw new lib.CommandError("Invalid token file");
		}
		await ctl.send(new lib.ControllerConfigSetFieldRequest(TOKEN, token));
		ctl.output.result({token: clear ? "removed" : "stored"});
	},
}));

export default async function(context: CtlPluginContext) {
	context.hooks.addCommands.attach(context.plugin.name, async root => { root.add(commands); });
}
