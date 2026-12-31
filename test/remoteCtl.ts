import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import * as ctl from "@clusterio/ctl";
import * as lib from "@clusterio/lib";
import {Check as matches} from "@sinclair/typebox/value";
import {expect, vi} from "vitest";
import {commands} from "../ctl.js";
import {operator} from "./controller.js";
import {it as base, type Start} from "./controllerFixtures.js";

type Cluster = Awaited<ReturnType<Start>>;
export const read = "core.controller.get_config";
export const write = "core.controller.update_config";

/** Run the actual Clusterio parser and formatter against the controller. Only the control link is in memory. */
export const it = base.extend("terminal", async ({directory}, {onCleanup}) => {
	const file = join(directory, "ctl.json");
	await writeFile(file, JSON.stringify({"ctl.controller_url": "http://controller.test/"}));
	// Clusterio 2.1.2 shares a logger. The development version takes one before argv.
	const logging = lib as {logger: lib.Logger} | {createLogger(): lib.Logger};
	const shared = "logger" in logging;
	const logger = shared ? logging.logger : logging.createLogger();
	const hooks = new ctl.CtlHooks(logger);
	hooks.addCommands.attach("chat_relay", async root => { root.add(commands); });
	vi.spyOn(logger, "verbose").mockReturnThis();
	const print = vi.spyOn(console, "log").mockImplementation(() => {});
	const originalExit = process.exitCode;
	onCleanup(() => { process.exitCode = originalExit; });

	async function parse(flags: string[]) {
		// Newer Clusterio loads plugins from disk in initialize(). Use its public
		// parser with our in-memory commands, as in @clusterio/ctl/testing.
		if ("createParser" in ctl && typeof ctl.createParser === "function") {
			const rootCommands = new lib.CommandTree({name: "clusterioctl", description: "Manage cluster"});
			await hooks.addCommands.invoke(rootCommands);
			const parser = ctl.createParser().strict().exitProcess(false).fail(false);
			commands.register(parser);
			const args = await parser.parseAsync(flags) as Parameters<typeof ctl.runCommand>[0];
			const ctlConfig = await lib.CtlConfig.fromFile("control", file);
			return {args, rootCommands, ctlConfig};
		}
		const argv = shared ? [flags, hooks, true] : [logger, flags, hooks, true];
		return ctl.initialize(...argv as Parameters<typeof ctl.initialize>);
	}

	return ({controller, call}: Cluster, permissions: string[] = [read, write], id = "operator") => {
		const user = operator(id, permissions);
		controller.users.set(user.id, user);
		controller.wsServer.controlConnections.set(1, {user});
		const send = vi.fn(async (message: object) => {
			const {permission, Response} = message.constructor as unknown as {
				permission: string | ((operator: typeof user, request: {data: object}) => void),
				Response?: {jsonSchema: Parameters<typeof matches>[0], fromJSON: (data: unknown) => unknown},
			};
			if (typeof permission === "string") {
				user.checkPermission(permission);
			} else {
				permission(user, {data: message});
			}
			if (message instanceof lib.ControllerConfigGetRequest) { return controller.config.toRemote("control"); }
			const data = await call(message);
			if (!Response) { return data; }
			const wire: unknown = JSON.parse(JSON.stringify(data));
			expect(matches(Response.jsonSchema, wire), message.constructor.name).toBe(true);
			return Response.fromJSON(wire);
		});
		return {
			send, user,
			async run<T = {review: string}>(...args: string[]): Promise<T> {
				// Refuse a missing command here, before yargs can exit the test runner.
				const child = commands.get(args[0]);
				expect(child instanceof lib.CommandTree ? child.get(args[1]) : child).toBeDefined();
				const flags = ["--config", file, "--output", "json", "chat-relay", ...args];
				const parsed = await parse(flags);
				const link = {send, config: parsed.ctlConfig} as unknown as ctl.Ctl;
				process.exitCode = 0;
				print.mockClear();
				await ctl.runCommand(parsed.args, parsed.rootCommands!, link);
				expect(print).toHaveBeenCalledOnce();
				return JSON.parse(print.mock.calls[0][0] as string);
			},
		};
	};
});
