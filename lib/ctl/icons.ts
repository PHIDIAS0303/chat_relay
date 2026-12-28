import type {Ctl} from "@clusterio/ctl";
import {Command, CommandError, type CommandTree} from "@clusterio/lib";
import {
	ApplyIconSyncRequest, ExternalEmojisRequest, IconJobRequest, IconPacksRequest, PackIconDoctorRequest,
	PlanIconSyncRequest, RemoveAppIconRequest, RemoveEmojiRequest, RemoveServerIconRequest, RenameEmojiRequest,
	type IconJob,
} from "../iconMessages.js";
import {ICON_CAPACITY, type ReportRow} from "../iconReport.js";
import {addable, keyOf, planProblem, removable, removalTarget, validateName} from "../iconReview.js";
import {applyOption, discordId, reviewed, show, writeOnce, type Builder} from "./review.js";

interface Scope { server?: string }
interface Target extends Scope { application: string }
interface Edit extends Target { id: string; apply?: string }

function serverOption(y: Builder) {
	y.option("server", {type: "string", nargs: 1, describe: "Discord server ID, omit for the bot application"});
}
function targetOptions(y: Builder) {
	serverOption(y);
	y.option("application", {type: "string", nargs: 1, demandOption: true, describe: "Expected application ID"});
}
function editOptions(y: Builder) {
	y.positional("id", {type: "string", describe: "Exact Discord emoji ID"});
	targetOptions(y);
	applyOption(y);
}
function packOption(y: Builder, required = true) {
	y.option("pack", {type: "number", nargs: 1, demandOption: required, describe: "Mod pack ID from icons packs"});
}

function requestedServer(args: Scope) {
	return args.server === undefined ? undefined : discordId(args.server, "server");
}
function checkApp(args: Target, actual: string | null) {
	if (discordId(args.application, "application") !== actual) {
		throw new CommandError("The Discord application changed. Check the selected bot.");
	}
}

async function inventory(ctl: Ctl, args: Scope, pack: number) {
	if (!Number.isSafeInteger(pack)) { throw new CommandError("Expected a numeric pack ID"); }
	const server = requestedServer(args);
	const report = await ctl.send(new PackIconDoctorRequest(pack, server));
	if (report.packId !== pack || report.server?.id !== server || !report.counts || !report.applicationId) {
		throw new CommandError(report.steps.join(" ") || "Could not verify this pack and Discord destination.");
	}
	return report;
}

function selectable(row: ReportRow) {
	return !row.quality && row.category !== "quality" && addable(row);
}

async function add(args: Target & {pack: number; selection: string[]}, ctl: Ctl) {
	const {pack, selection} = args;
	if (!selection.length || selection.length > ICON_CAPACITY || new Set(selection).size !== selection.length) {
		throw new CommandError(`Choose 1 to ${ICON_CAPACITY} different icons.`);
	}
	const report = await inventory(ctl, args, pack);
	checkApp(args, report.applicationId);
	if (report.server && !report.server.canCreate) {
		throw new CommandError("The bot needs Create Expressions to add server emojis.");
	}
	const available = new Map(report.rows.filter(selectable).map(row => [keyOf(row), row]));
	const rows = selection.map(key => {
		const row = available.get(key);
		if (!row) { throw new CommandError("Choose available category:id values from icons list."); }
		return row;
	});
	const refs = rows.map(({category, id}) => ({category, id}));
	const plan = await ctl.send(new PlanIconSyncRequest({packId: pack}, refs, args.server));
	const problem = planProblem(plan, report, rows, args.server, Date.now());
	if (problem) { throw new CommandError(problem); }
	const {id, ...details} = plan;
	show(ctl, {applied: false, review: id, ...details});
}

function jobId(value: string) {
	if (typeof value !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)) {
		throw new CommandError("Use the exact review or job ID returned by the controller.");
	}
	return value;
}

function progress(ctl: Ctl, job?: IconJob) {
	if (job?.state === "failed" || job?.state === "cancelled") {
		show(ctl, {
			job, problem: "Check Discord and preview the same selectors with icons add to see reuse or retry actions.",
		});
		process.exitCode = 1;
	} else {
		show(ctl, {job: job ?? null});
	}
}

async function external(ctl: Ctl, args: Scope) {
	const server = requestedServer(args);
	const result = await ctl.send(new ExternalEmojisRequest(server));
	if (server !== result.serverId || server && !result.serverName) {
		throw new CommandError("Could not verify the Discord server.");
	}
	if (server && !result.canRename) {
		throw new CommandError("The bot needs Manage Expressions to edit other people's server emojis.");
	}
	return result;
}

async function editExternal(ctl: Ctl, args: Edit, name?: string) {
	const {applicationId, serverId, serverName, emojis} = await external(ctl, args);
	checkApp(args, applicationId);
	const id = discordId(args.id, "emoji");
	const entry = emojis.find(row => row.id === id);
	if (!entry) { throw new CommandError("Choose an editable emoji from icons external."); }
	const target = {applicationId, serverId, serverName, id, oldName: entry.name};
	if (name !== undefined) {
		const problem = validateName(emojis, entry, name);
		if (problem || name === entry.name) { throw new CommandError(problem || "Choose a different name."); }
		const change = {action: "rename", ...target, name};
		if (!reviewed(ctl, args.apply, change)) { return; }
		const request = new RenameEmojiRequest(applicationId, id, entry.name, name, serverId, serverName);
		await writeOnce("Check icons external", () => ctl.send(request));
		show(ctl, {applied: true, ...change});
	} else {
		const change = {action: "delete external emoji from Discord", ...target};
		if (!reviewed(ctl, args.apply, change)) { return; }
		const request = new RemoveEmojiRequest(applicationId, id, entry.name, serverId, serverName);
		await writeOnce("Check icons external", () => ctl.send(request));
		show(ctl, {applied: true, ...change});
	}
}

async function remove(args: Edit & {external?: boolean; pack?: number}, ctl: Ctl) {
	if (Boolean(args.external) === (args.pack !== undefined)) {
		throw new CommandError("Choose --pack for a linked emoji or --external for an unlinked one.");
	}
	if (args.pack === undefined) { return editExternal(ctl, args); }
	const id = discordId(args.id, "emoji");
	const report = await inventory(ctl, args, args.pack);
	checkApp(args, report.applicationId);
	const linked = report.rows.filter(row => row.emojiId === id);
	const first = linked.find(row => removable(row) && row.category !== "quality" && !row.quality);
	if (!first) { throw new CommandError("Select a removable linked emoji from icons list."); }
	const target = removalTarget(args.application, args.pack, first);
	const {server} = report;
	const change = {
		action: "delete emoji from Discord and remove all its links", applicationId: args.application,
		serverId: server?.id, serverName: server?.name, packId: args.pack, revision: report.revision,
		id, oldName: first.emojiName, linked: linked.map(keyOf).sort(), impact: first.removal,
	};
	if (!reviewed(ctl, args.apply, change)) { return; }
	await writeOnce("Check icons list", () => (
		server ? ctl.send(new RemoveServerIconRequest(...target, server.id, server.name))
			: ctl.send(new RemoveAppIconRequest(...target))
	));
	show(ctl, {applied: true, ...change});
}

export function registerIconCommands(icons: CommandTree) {
	icons.add(new Command({
		definition: ["packs", "List mod packs with a usable artwork catalog"],
		handler: async (_, ctl: Ctl) => show(ctl, await ctl.send(new IconPacksRequest())),
	}));
	icons.add(new Command({
		definition: ["list", "List available artwork, registered emojis, shared links and slot usage", y => {
			packOption(y);
			serverOption(y);
		}],
		handler: async (args: Scope & {pack: number}, ctl: Ctl) => {
			const report = await inventory(ctl, args, args.pack);
			// Keep the catalog and slot counts. Only the dashboard needs the tab images.
			show(ctl, {...report, layout: undefined, rows: report.rows.map(row => ({
				...row, selector: keyOf(row), addable: report.server?.canCreate !== false && selectable(row),
			}))});
		},
	}));
	icons.add(new Command({
		definition: ["add <selection..>", "Preview a batch of catalog icons for this destination", y => {
			y.positional("selection", {type: "string", array: true, describe: "One or more category:id selectors"});
			packOption(y);
			targetOptions(y);
		}],
		handler: add,
	}));
	icons.add(new Command({
		definition: ["apply <review>", "Start only the most recently reviewed upload for this account", y => {
			y.positional("review", {type: "string", describe: "Five-minute review ID from icons add"});
		}],
		handler: async ({review}: {review: string}, ctl: Ctl) => {
			const request = new ApplyIconSyncRequest(jobId(review));
			const job = await writeOnce("Check icons job and the latest preview", () => ctl.send(request));
			progress(ctl, job);
		},
	}));
	icons.add(new Command({
		definition: ["job", "Check the last upload for this account or stop that job between uploads", y => {
			y.option("expect", {type: "string", nargs: 1, describe: "Fail unless this job ID is still current"});
			y.option("cancel", {type: "string", nargs: 1, describe: "Exact job ID to stop"});
		}],
		handler: async ({cancel, expect}: {cancel?: string; expect?: string}, ctl: Ctl) => {
			const id = expect === undefined ? cancel : jobId(expect);
			if (cancel !== undefined && cancel !== id) {
				throw new CommandError("Use the same job ID for cancellation.");
			}
			const request = new IconJobRequest(cancel === undefined ? undefined : jobId(cancel));
			const {job} = await (cancel ? writeOnce("Check icons job", () => ctl.send(request)) : ctl.send(request));
			if (id && job?.id !== id) {
				throw new CommandError("Job changed or missing. Verify the upload in Discord before planning again.");
			}
			progress(ctl, job);
		},
	}));
	icons.add(new Command({
		definition: ["external", "List editable Discord emojis outside the registry", serverOption],
		handler: async (args: Scope, ctl: Ctl) => show(ctl, await external(ctl, args)),
	}));
	icons.add(new Command({
		definition: ["rename <id> <name>", "Preview a rename of an editable external Discord emoji", y => {
			editOptions(y);
			y.positional("name", {type: "string", describe: "New Discord emoji name"});
		}],
		handler: async (args: Edit & {name: string}, ctl: Ctl) => editExternal(ctl, args, args.name),
	}));
	icons.add(new Command({
		definition: ["remove <id>", "Preview permanent Discord deletion and the impact on linked objects", y => {
			editOptions(y);
			packOption(y, false);
			y.option("external", {type: "boolean", describe: "Delete an external emoji instead of a linked emoji"});
		}],
		handler: remove,
	}));
}
