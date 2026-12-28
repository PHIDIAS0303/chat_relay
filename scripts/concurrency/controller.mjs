// Use the installed controller and built plugin in a private, temporary cluster.
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {mkdir, mkdtemp, rm} from "node:fs/promises";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Controller} from "@clusterio/controller";
import * as lib from "@clusterio/lib";
import {getGlobalDispatcher, MockAgent, setGlobalDispatcher} from "undici";

const host = "127.0.0.1";

// Clusterio requires a positive port number. A failed bind must stop the test before opening either page.
async function unusedPort() {
	const server = createServer().listen(0, host);
	await once(server, "listening");
	const {port} = server.address();
	server.close();
	await once(server, "close");
	assert(port !== 8080);
	return port;
}

// Clusterio registers message types and configuration fields once per process.
export async function loadTestPlugins(plugins) {
	const infos = await lib.loadPluginInfos(new Map(Object.entries(plugins)));
	assert.equal(infos.length, Object.keys(plugins).length, "Build the plugins before running the browser test");
	lib.registerPluginMessages(infos);
	lib.registerPluginPermissions(infos);
	lib.addPluginConfigFields(infos);
	await lib.loadPluginMigrations(infos);
	return infos;
}

export async function withController(plugins, {settings = {}, instances = []}, run) {
	const root = await mkdtemp(join(tmpdir(), "clusterio-tabs-"));
	const previous = getGlobalDispatcher();
	const agent = new MockAgent();
	agent.disableNetConnect();
	setGlobalDispatcher(agent);
	const silent = lib.logger.silent;
	lib.logger.silent = true;
	try {
		const port = await unusedPort();
		const config = new lib.ControllerConfig("controller", {
			...settings,
			"controller.http_port": port,
			"controller.bind_address": host,
			"controller.system_metrics_interval": 0,
			"controller.database_directory": join(root, "database"),
			"controller.mods_directory": join(root, "mods"),
			"controller.auth_secret": randomBytes(64).toString("base64"),
		}, join(root, "config.json"));
		const controller = await Controller.fromConfig(config, plugins, lib.logger);
		const admin = controller.users.getOrCreateUser("tester");
		admin.roleIds.add(lib.Role.DefaultAdminRoleId);
		admin.isAdmin = true;
		admin.saveRecord();
		const logDirectory = join(root, "logs");
		await mkdir(join(logDirectory, "cluster"), {recursive: true});
		await controller.start({logDirectory});
		try {
			assert(controller.httpServer?.listening && controller.loadedPlugins.size === plugins.length);
			for (const fields of instances) {
				await controller.instances.createInstance(new lib.InstanceConfig("controller", fields));
			}
			const origin = `http://${host}:${port}`;
			await run({origin, token: controller.users.signUserToken(admin), controller});
		} finally {
			await controller.stop();
		}
	} finally {
		lib.logger.silent = silent;
		setGlobalDispatcher(previous);
		await agent.close();
		await rm(root, {recursive: true, force: true, maxRetries: 3});
	}
}
