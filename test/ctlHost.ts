import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {
	CommandTree, ControllerConfigGetRequest, ControllerConfigSetRequest,
	type ControllerConfig, type ControllerConfigFields, type Link,
} from "@clusterio/lib";
import {commands} from "../ctl.js";

/** Staged as Clusterio does for a control connection: text replaces a field, an object sets its properties. */
function store(config: ControllerConfig, {fields}: ControllerConfigSetRequest) {
	try {
		for (const [name, value] of Object.entries(fields)) {
			const field = name as keyof ControllerConfigFields;
			if (typeof value === "string") {
				config.stage(field, value, "control");
			} else {
				for (const [prop, item] of Object.entries(value)) { config.stageProp(field, prop, item, "control"); }
			}
		}
		config.commitStaging();
	} finally {
		config.revertStaging();
	}
}

/** Run `clusterioctl chat-relay <name>` on the config of a controller. Returns what it prints. */
export async function runCtl(
	config: ControllerConfig, name: string, args: Record<string, unknown>,
	read: () => unknown = () => config.toRemote("control"),
) {
	let printed: unknown;
	const ctl = {
		async send(request: object) {
			if (request instanceof ControllerConfigGetRequest) { return read(); }
			if (request instanceof ControllerConfigSetRequest) { return store(config, request); }
			// No instances. The commands ask for nothing else.
			return [];
		},
		output: {result(data: unknown) { printed = data; }},
	};
	const command = commands.get(name);
	if (!command || command instanceof CommandTree) { throw new Error(`No command ${name}`); }
	// The commands of Chat Relay use only these two parts of the connection.
	await command.run(args, ctl as unknown as Link);
	return printed;
}

export async function importSeed(
	config: ControllerConfig, controller: object, {dryRun, read}: {dryRun?: boolean, read?: () => unknown} = {},
) {
	const directory = await mkdtemp(join(tmpdir(), "chat-relay-seed-"));
	try {
		const file = join(directory, "relay.json");
		await writeFile(file, JSON.stringify({version: 1, controller}));
		return await runCtl(config, "import", {file, dryRun}, read);
	} finally {
		await rm(directory, {recursive: true, force: true});
	}
}
