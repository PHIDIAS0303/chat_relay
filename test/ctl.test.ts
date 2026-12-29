import {mkdtemp, readFile, rm, stat, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Readable} from "node:stream";
import {
	CommandError, ControllerConfigGetRequest, ControllerConfigSetFieldRequest,
	ControllerConfigSetRequest, InstanceConfigGetRequest, InstanceConfigSetRequest, InstanceDetailsListRequest,
} from "@clusterio/lib";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {commands} from "../ctl.js";
import {AppEmojiNamesRequest, MAX_TOKEN_LENGTH} from "../index.js";
import {controllerConfig, instanceConfig} from "./controller.js";
import {anyField, runCommand} from "./fakes.js";

const CHAT = "111111111111111111";
const OTHER = "222222222222222222";
const TOKEN = "chat_relay.discord_bot_token";
const SECRET = "secret-token.value_1";
let directory: string;

beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "chat-relay-ctl-")); });
afterEach(async () => {
	vi.restoreAllMocks();
	await rm(directory, {recursive: true, force: true});
});

/** A cluster that answers the config requests with real configs, and counts what is written. */
function cluster() {
	const controller = controllerConfig({"chat_relay.default_channel_id": CHAT, [TOKEN]: SECRET});
	const instances = new Map([
		[1, {name: "Nauvis", isTemplate: false, config: instanceConfig()}],
		[2, {name: "Vulcanus", isTemplate: false, config: instanceConfig({"chat_relay.channel_id": OTHER})}],
		[3, {name: "Template", isTemplate: true, config: instanceConfig()}],
	]);
	const writes: object[] = [];
	const store = (config: typeof controller | ReturnType<typeof instanceConfig>, fields: Record<string, unknown>) => {
		for (const [field, value] of Object.entries(fields)) { anyField(config).set(field, value, "control"); }
	};
	const send = vi.fn(async (request: object): Promise<unknown> => {
		if (request instanceof ControllerConfigGetRequest) { return controller.toRemote("control"); }
		if (request instanceof InstanceConfigGetRequest) {
			return instances.get(request.instanceId)!.config.toRemote("control");
		}
		if (request instanceof InstanceDetailsListRequest) {
			return [...instances].map(([id, {name, isTemplate}]) => ({id, name, isTemplate}));
		}
		writes.push(request);
		if (request instanceof ControllerConfigSetRequest) { return store(controller, request.fields); }
		if (request instanceof ControllerConfigSetFieldRequest) {
			return store(controller, {[request.field]: request.value});
		}
		if (request instanceof InstanceConfigSetRequest) {
			return store(instances.get(request.instanceId)!.config, request.fields);
		}
		throw new Error(`Unexpected ${request.constructor.name}`);
	});
	const result = vi.fn((_data: unknown, _human?: () => void) => {});
	return {controller, instances, writes, send, result};
}
type World = ReturnType<typeof cluster>;

async function run({send, result}: Pick<World, "send" | "result">, path: string, args: Record<string, unknown>) {
	await runCommand(commands, path, args, {send, output: {result}});
}

async function file(content: string, name = "input") {
	const path = join(directory, name);
	await writeFile(path, content);
	return path;
}
const stdin = (content: string) => {
	vi.spyOn(process, "stdin", "get").mockReturnValue(Readable.from([Buffer.from(content)]) as typeof process.stdin);
};

describe("clusterioctl chat-relay set", () => {
	it("stores a changed setting, and with --dry-run only names it", async () => {
		const world = cluster();
		const args = {field: "notify-autosaves", value: "on"};
		const changes = ["controller/chat_relay.notify_autosaves"];
		await run(world, "set", {...args, dryRun: true});
		expect(world.result.mock.lastCall).toEqual([{dryRun: true, changes}]);
		expect(world.writes).toEqual([]);

		await run(world, "set", args);
		expect(world.result.mock.lastCall).toEqual([{dryRun: false, changes}]);
		expect(world.controller.get("chat_relay.notify_autosaves")).toBe(true);

		await run(world, "set", args);
		expect(world.result.mock.lastCall).toEqual([{dryRun: false, changes: []}]);
		expect(world.writes).toHaveLength(1);
	});

	it.each([["name", "Vulcanus"], ["ID", "2"]])("writes to the instance given by %s alone", async (_by, instance) => {
		const world = cluster();
		await run(world, "set", {field: "channel_id", value: "clear", instance});
		expect(world.writes).toEqual([new InstanceConfigSetRequest(2, {"chat_relay.channel_id": ""})]);
		expect(world.instances.get(2)!.config.get("chat_relay.channel_id")).toBeNull();
	});

	it.each([
		[{field: "unknown", value: "on"}, "Unknown or repeated Chat Relay setting: unknown"],
		[{field: "notify-autosaves", value: "maybe"}, "chat_relay.notify_autosaves needs true or false"],
		[{field: "default-channel-id", value: "general"}, "needs a quoted Discord channel ID"],
		[{field: "message-template", value: "no content"}, "Include {content}"],
		[{field: "channel-id", value: CHAT}, "Unknown or repeated Chat Relay setting"],
		[{field: "notify-autosaves", value: "on", instance: "Nauvis"}, "Unknown or repeated Chat Relay setting"],
		[{field: "channel-id", value: CHAT, instance: "Gleba"}, "Missing or ambiguous instance: Gleba"],
		[{field: "channel-id", value: CHAT, instance: "Template"}, "Missing or ambiguous instance: Template"],
		[{field: "discord-bot-token", value: SECRET}, "Unknown or repeated Chat Relay setting: discord-bot-token"],
	])("refuses %j without writing", async (args, message) => {
		const world = cluster();
		const error = await run(world, "set", args).catch(err => err);
		expect(error).toBeInstanceOf(CommandError);
		expect(error.message).toContain(message);
		expect(error.message).not.toContain(SECRET);
		expect(world.writes).toEqual([]);
		expect(world.result).not.toHaveBeenCalled();
	});
});

describe("clusterioctl chat-relay import", () => {
	it("previews and imports the partial settings file from the guide", async () => {
		const guide = await readFile(new URL("../docs/seeding.md", import.meta.url), "utf8");
		const example = guide.match(/```json\r?\n([^]*?)```/);
		expect.assert(example);
		const world = cluster();
		const path = await file(example[1]);
		await run(world, "import", {file: path, dryRun: true});
		expect(world.writes).toEqual([]);
		expect(world.result.mock.lastCall).toMatchObject([{dryRun: true, changes: expect.arrayContaining([
			"controller/chat_relay.default_maintenance_channel_id", "2/chat_relay.channel_id",
		])}]);
		await run(world, "import", {file: path});
		expect(world.controller.get("chat_relay.notify_autosaves")).toBe(true);
		expect(world.controller.get("chat_relay.separate_maintenance_channel")).toBe(true);
		expect(world.controller.get("chat_relay.maintenance_autosaves")).toBe(true);
		expect(world.controller.get("chat_relay.both_autosaves")).toBe(false);
		expect(world.instances.get(2)!.config.get("chat_relay.channel_id")).toBeNull();
		await run(world, "import", {file: path, dryRun: true});
		expect(world.result.mock.lastCall).toEqual([{dryRun: true, changes: []}]);
	});

	const seed = {
		version: 1,
		controller: {default_channel_id: CHAT, notify_autosaves: true, message_template: "> {content}"},
		instances: [{name: "Nauvis", settings: {channel_id: OTHER}}, {id: 2, settings: {channel_id: OTHER}}],
	};
	const changes = [
		"controller/chat_relay.notify_autosaves", "controller/chat_relay.message_template", "1/chat_relay.channel_id",
	];

	it("writes only what differs, in one request per config, and nothing with --dry-run", async () => {
		const world = cluster();
		// As Notepad saves it.
		const path = await file(`\uFEFF${JSON.stringify(seed)}`);
		await run(world, "import", {file: path, dryRun: true});
		expect(world.result.mock.lastCall).toEqual([{dryRun: true, changes}]);
		expect(world.writes).toEqual([]);

		await run(world, "import", {file: path});
		expect(world.result.mock.lastCall).toEqual([{dryRun: false, changes}]);
		expect(world.writes).toEqual([
			new ControllerConfigSetRequest({
				"chat_relay.notify_autosaves": "true", "chat_relay.message_template": "> {content}",
			}),
			new InstanceConfigSetRequest(1, {"chat_relay.channel_id": OTHER}),
		]);
	});

	// yargs passes a positional dash on as an empty text.
	it.each(["-", ""])("reads stdin for %j", async path => {
		const world = cluster();
		stdin(JSON.stringify({version: 1, controller: {notify_autosaves: true}}));
		await run(world, "import", {file: path});
		expect(world.controller.get("chat_relay.notify_autosaves")).toBe(true);
	});

	it.each([
		["a mistake in a later row", {...seed, instances: [...seed.instances, {name: "Gleba", settings: {}}]}, "Gleba"],
		["an invalid value", {...seed, instances: [{id: 1, settings: {channel_id: "general"}}]}, "Discord channel ID"],
		["a repeated instance", {...seed, instances: [seed.instances[1], seed.instances[1]]}, "Duplicate instance 2"],
		["another version", {...seed, version: 3}, "Expected Chat Relay seed version 1"],
		["no object", [], "Expected object for seed"],
	])("writes nothing for a seed with %s", async (_what, data, message) => {
		const world = cluster();
		const error = await run(world, "import", {file: await file(JSON.stringify(data))}).catch(err => err);
		expect(error).toBeInstanceOf(CommandError);
		expect(error.message).toContain(message);
		expect(world.writes).toEqual([]);
	});

	it("does not repeat a file it cannot read or parse", async () => {
		const world = cluster();
		const missing = join(directory, "missing.json");
		await expect(run(world, "import", {file: missing}))
			.rejects.toThrow(new CommandError("Cannot read input file"));
		const broken = await file(`{"controller": "${SECRET}"`);
		await expect(run(world, "import", {file: broken}))
			.rejects.toThrow(new CommandError("Invalid Chat Relay JSON"));
		expect(world.send).not.toHaveBeenCalled();
	});
});

describe("clusterioctl chat-relay export", () => {
	it("writes a seed that imports without changes, omitting the token and templates", async () => {
		const world = cluster();
		const path = join(directory, "relay.json");
		await run(world, "export", {file: path});
		expect(world.result.mock.lastCall).toEqual([{file: path, instances: 2}]);
		const text = await readFile(path, "utf8");
		expect(text).not.toMatch(/token|secret/);
		expect(JSON.parse(text)).toMatchObject({
			version: 1, controller: {default_channel_id: CHAT},
			instances: [{id: 1, name: "Nauvis"}, {id: 2, name: "Vulcanus", settings: {channel_id: OTHER}}],
		});
		// It can hold an invite. Windows has no such permission bits.
		if (process.platform !== "win32") { expect((await stat(path)).mode & 0o777).toBe(0o600); }

		await run(world, "import", {file: path});
		expect(world.result.mock.lastCall).toEqual([{dryRun: false, changes: []}]);
		expect(world.writes).toEqual([]);
	});

	it("never overwrites a file", async () => {
		const world = cluster();
		const path = await file("keep");
		await expect(run(world, "export", {file: path})).rejects.toThrow(/EEXIST/);
		expect(await readFile(path, "utf8")).toBe("keep");
		expect(world.result).not.toHaveBeenCalled();
	});

	it.each([undefined, "-"])("prints the seed for the file %j", async path => {
		const world = cluster();
		const print = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		await run(world, "export", {file: path});
		const [seed, human] = world.result.mock.lastCall!;
		human!();
		const printed = print.mock.lastCall![0];
		print.mockRestore();
		expect(JSON.parse(String(printed))).toEqual(seed);
	});
});

describe("clusterioctl chat-relay token", () => {
	it("stores a token from a file or stdin without its line ending, and never prints it", async () => {
		for (const path of [await file("new.token_1\r\n"), "-"]) {
			const world = cluster();
			stdin("new.token_1\n");
			await run(world, "token", {file: path});
			expect(world.controller.get(TOKEN)).toBe("new.token_1");
			expect(world.result.mock.calls).toEqual([[{token: "stored"}]]);
		}
	});

	it("removes the token with --clear", async () => {
		const world = cluster();
		await run(world, "token", {clear: true});
		expect(world.controller.get(TOKEN)).toBeNull();
		expect(world.result.mock.calls).toEqual([[{token: "removed"}]]);
	});

	it("needs exactly one of --file and --clear", async () => {
		const world = cluster();
		for (const args of [{}, {file: "token", clear: true}]) {
			await expect(run(world, "token", args))
				.rejects.toThrow(new CommandError("Choose either --file or --clear"));
		}
		expect(world.send).not.toHaveBeenCalled();
	});

	it.each([
		["nothing", " \n"], ["two lines", "first\nsecond"], ["a label", "Bot: secret"],
		["more than a token", "a".repeat(MAX_TOKEN_LENGTH + 1)],
	])("keeps the stored token when the file holds %s", async (_what, content) => {
		const world = cluster();
		await expect(run(world, "token", {file: await file(content)}))
			.rejects.toThrow(new CommandError("Invalid token file"));
		expect(world.controller.get(TOKEN)).toBe(SECRET);
		expect(world.writes).toEqual([]);
	});
});

describe("clusterioctl chat-relay icons", () => {
	it.each([
		{application: "general", pack: 1}, {application: CHAT, pack: 1.5}, {application: CHAT, pack: NaN},
	])("refuses names for %j before sending", async args => {
		const world = cluster();
		await expect(run(world, "icons names", {...args, apply: true})).rejects.toBeInstanceOf(CommandError);
		expect(world.send).not.toHaveBeenCalled();
	});

	it("stops applying names at the first batch that fails, and reports no result", async () => {
		const changes = Array.from({length: 20}, (_, i) => (
			{id: `${CHAT.slice(2)}${10 + i}`, oldName: "old", name: `n_${i}`}
		));
		const send = vi.fn(async (request: object): Promise<unknown> => {
			const {changes: batch} = request as AppEmojiNamesRequest;
			if (batch === undefined) { return changes; }
			if (batch[0].name === "n_8") { throw new Error("Preview again before retrying."); }
			return batch;
		});
		const result = vi.fn();
		await expect(run({send, result}, "icons names", {application: CHAT, pack: 1, apply: true}))
			.rejects.toThrow("Preview again");
		expect(send.mock.calls.map(([request]) => (request as AppEmojiNamesRequest).changes?.length))
			.toEqual([undefined, 8, 8]);
		expect(result).not.toHaveBeenCalled();
	});

	it("refuses a doctor without a numeric instance before sending", async () => {
		const world = cluster();
		await expect(run(world, "icons doctor", {instance: NaN})).rejects.toThrow("Expected a numeric instance ID");
		expect(world.send).not.toHaveBeenCalled();
	});
});
