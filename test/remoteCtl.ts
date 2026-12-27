import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import {CtlHooks, initialize, runCommand, type Ctl} from "@clusterio/ctl";
import {CommandTree, ControllerConfigGetRequest, logger} from "@clusterio/lib";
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
	const hooks = new CtlHooks(logger);
	hooks.addCommands.attach("chat_relay", async root => { root.add(commands); });
	vi.spyOn(logger, "verbose").mockReturnThis();
	const print = vi.spyOn(console, "log").mockImplementation(() => {});
	const originalExit = process.exitCode;
	onCleanup(() => { process.exitCode = originalExit; });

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
			if (message instanceof ControllerConfigGetRequest) { return controller.config.toRemote("control"); }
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
				expect(child instanceof CommandTree ? child.get(args[1]) : child).toBeDefined();
				const flags = ["--config", file, "--output", "json", "chat-relay", ...args];
				const parsed = await initialize(flags, hooks, true);
				const link = {send, config: parsed.ctlConfig} as unknown as Ctl;
				process.exitCode = 0;
				print.mockClear();
				await runCommand(parsed.args, parsed.rootCommands!, link);
				expect(print).toHaveBeenCalledOnce();
				return JSON.parse(print.mock.calls[0][0] as string);
			},
		};
	};
});
