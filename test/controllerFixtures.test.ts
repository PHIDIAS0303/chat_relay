import {access} from "node:fs/promises";
import {ControllerConfig} from "@clusterio/lib";
import {getGlobalDispatcher} from "undici";
import {afterAll, describe, expect, vi} from "vitest";
import {DISCORD_JS} from "../discord/bot.js";
import {it} from "./controllerFixtures.js";
import {anyField} from "./fakes.js";

describe("A restarted controller", () => {
	it("keeps the version and port reported by a host that is still running", async ({start}) => {
		const played = {factorioVersion: "2.0.77", gamePort: 34200} as const;
		const before = await start({}, {instances: [{
			id: 1, settings: {"factorio.version": "2.0.1", "factorio.game_port": 1000}, ...played,
		}]});
		expect(before.records[0]).toMatchObject(played);
		const after = await before.restart();
		expect(after.records[0]).toMatchObject({status: "running", ...played});
		expect(after.records[0].config.get("factorio.game_port")).toBe(1000);
	});

	it("has the settings that were saved, and not those that were only in memory", async ({start}) => {
		const cluster = await start({"controller.name": "saved"}, {instances: [{id: 1}, {id: 2}]});
		for (const config of [cluster.controller.config, cluster.records[1].config]) {
			const save = config.save.bind(config);
			config.save = async () => {
				await save();
				anyField(config).set(config instanceof ControllerConfig ? "controller.name" : "instance.name", "lost");
			};
		}
		const {controller, records} = await cluster.restart();
		expect(cluster.controller.config.get("controller.name")).toBe("lost");
		expect(controller.config.get("controller.name")).toBe("saved");
		expect(records.map(({id, config}) => [id, config.get("instance.name")])).toEqual([
			[1, "Instance 1"], [2, "Instance 2"],
		]);
	});
});

describe("Two controllers of which one fails to stop", () => {
	const stopped: string[] = [];

	it.fails("fail the test after the other one stopped", async ({start}) => {
		const [broken, good] = [await start(), await start()];
		broken.hooks.shutdown.attach("test", async () => { throw new Error("stuck"); });
		good.hooks.shutdown.attach("test", () => { stopped.push("good"); });
	});

	afterAll(() => { expect(stopped).toEqual(["good"]); });
});

describe("The fixtures of a test that fails halfway", () => {
	const network = getGlobalDispatcher();
	const atlasShare = process.env["CHAT_RELAY_ATLAS_SHARE"];
	const exists = (path: string) => access(path).then(() => true, () => false);
	const seen: string[] = [];
	let folder = "";

	it.fails("are cleaned up, the controller before its Discord", async ({start, discord, directory}) => {
		folder = directory;
		vi.stubEnv("CHAT_RELAY_ATLAS_SHARE", "coop");
		const {hooks} = await start();
		expect(vi.isFakeTimers()).toBe(true);
		const look = async (what: string) => {
			const connected = getGlobalDispatcher() !== network;
			seen.push(`${what}, ${connected ? "on" : "off"}line, folder ${await exists(directory) ? "there" : "gone"}`);
		};
		hooks.shutdown.attach("test", () => look("controller stopped"));
		const close = discord.close.bind(discord);
		discord.close = async () => {
			await close();
			await look("Discord closed");
		};
		throw new Error("halfway");
	});

	afterAll(async () => {
		expect(seen).toEqual([
			"controller stopped, online, folder there", "Discord closed, offline, folder there",
		]);
		expect(await exists(folder)).toBe(false);
		expect(vi.isFakeTimers()).toBe(false);
		expect(vi.isMockFunction(DISCORD_JS.gateway)).toBe(false);
		expect(process.env["CHAT_RELAY_ATLAS_SHARE"]).toBe(atlasShare);
	});
});
