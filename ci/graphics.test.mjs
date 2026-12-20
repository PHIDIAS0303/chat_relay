// Optional local test across both built plugins. Public CI uses the published catalog reader.
import assert from "node:assert/strict";
import {mkdir, mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {test} from "node:test";
import {pathToFileURL} from "node:url";
import {PNG} from "pngjs";
import {ControllerHooks} from "@clusterio/controller";
import * as lib from "@clusterio/lib";
import {
	IconPacksRequest, IconThumbnailsRequest, ImageExportRequest, PackIconDoctorRequest,
} from "../dist/node/index.js";
import {IconDoctorRequest} from "../dist/node/lib/iconReport.js";

const checkout = process.env.GRAPHICS_CHECKOUT;
assert.ok(checkout, "Set GRAPHICS_CHECKOUT to the Clusterio Graphics checkout");
const graphicsFile = name => pathToFileURL(resolve(checkout, name)).href;
const {buildFixture, serializeFixture} = await import(graphicsFile("test/fixtures/open-chat-relay.mjs"));
const {describePack} = await import(graphicsFile("packages/plugin/pack.js"));

test("both plugins use the same synthetic fixture as a fresh Graphics export", async () => {
	const fixture = "test/fixtures/chat-relay-v1.json";
	const expected = await readFile(new URL(`../${fixture}`, import.meta.url), "utf8");
	assert.equal(await readFile(resolve(checkout, fixture), "utf8"), expected);
	assert.equal(await serializeFixture(), expected);
});

test("both controller plugins exchange a validated catalog and serve a scoped preview over a virtual link", async t => {
	const directory = await mkdtemp(join(tmpdir(), "relay-controllers-"));
	t.after(() => rm(directory, {recursive: true, force: true}));
	const infos = await lib.loadPluginInfos(new Map([
		["chat_relay", resolve(import.meta.dirname, "..")],
		["graphics", resolve(checkout, "packages/plugin")],
	]));
	assert.equal(infos.length, 2);
	lib.addPluginConfigFields(infos);
	lib.registerPluginMessages(infos);
	lib.registerPluginPermissions(infos);
	const config = new lib.ControllerConfig("controller");
	config.set("controller.database_directory", directory);
	config.set("controller.default_mod_pack_id", 42);
	config.set("graphics.host_id", 7);
	const pack = {
		id: 42, name: "Synthetic", mods: new Map(), factorioVersion: "2.0.0",
		exportManifest: {assets: {
			defines: `defines.${"a".repeat(40)}.json`, prototypes: `prototypes.${"b".repeat(40)}.json`,
		}},
	};
	const output = join(directory, "graphics", String(pack.id));
	await mkdir(output, {recursive: true});
	await buildFixture(output, describePack(pack));
	const [a, b] = lib.VirtualConnector.makePair(new lib.Address(lib.Address.control, 1),
		new lib.Address(lib.Address.controller, 0));
	const control = new lib.Link(a);
	const server = new lib.Link(b);
	control.validateSent = true;
	server.validateSent = true;
	const logger = {info() {}, warn: t.diagnostic.bind(t), error: t.diagnostic.bind(t), child() { return this; }};
	const hooks = new ControllerHooks(logger);
	const instances = new Map([[1, {id: 1, status: "stopped", config: new lib.InstanceConfig("controller")}]]);
	const modPacks = new Map([[pack.id, pack]]);
	const controller = {
		hooks, config, instances, modPacks, wsServer: {hostConnections: new Map()},
		handle: server.handle.bind(server),
	};
	const {loaded} = await lib.PluginLoader.load({
		type: "controller", installed: infos, load: infos, logger, context: {controller},
	});
	try {
		const provider = loaded.get(infos.find(info => info.name === "graphics"));
		await t.waitFor(() => assert.ok(provider.catalog(pack.id)));
		const reader = await provider.openReader(provider.catalog(pack.id));
		const rows = reader.inventoryV1(["item"]);
		assert.equal(rows.length, 3);
		assert.equal(new Set(rows.map(row => row.digest)).size, 2);
		const preview = await control.send(new ImageExportRequest());
		assert.equal(preview.achievements, 1);
		assert.equal(preview.research, 1);
		const report = await control.send(new IconDoctorRequest(1));
		assert.equal(report.applicationId, null);
		assert.equal(report.usable, 5);
		assert.equal(report.sheet, null);
		const query = new IconThumbnailsRequest(1, report.revision, [
			{category: "item", id: "iron-plate"},
			{category: "item", id: "iron-plate", quality: "legendary"},
			{category: "space-location", id: "nauvis"},
		]);
		const icons = await control.send(query);
		const pixels = icons.map(icon => PNG.sync.read(Buffer.from(icon, "base64")));
		assert.deepEqual(pixels.map(tile => tile.width), [32, 32, 32]);
		assert.deepEqual(pixels.map(tile => tile.data[31 * 32 * 4]), [40, 70, 120]);
		// A Graphics-only export stays usable even when no instance references it.
		instances.clear();
		assert.deepEqual(await control.send(new IconPacksRequest()), [{id: pack.id, name: pack.name}]);
		const direct = await control.send(new PackIconDoctorRequest(pack.id));
		assert.equal(direct.packId, pack.id);
		assert.equal(direct.instanceId, undefined);
		assert.equal(direct.revision, report.revision);
		assert.equal(direct.usable, report.usable);
		const byPack = new IconThumbnailsRequest({packId: pack.id}, direct.revision, query.selection);
		assert.deepEqual(await control.send(byPack), icons);
		pack.isDeleted = true;
		await hooks.modPacksUpdated.invoke([pack]);
		assert.equal(provider.catalog(pack.id), undefined);
		assert.throws(() => reader.inventoryV1(["item"]), /Stale/);
		const removed = await control.send(new ImageExportRequest());
		assert.equal(removed.achievements, 0);
		assert.equal(removed.research, 0);
		assert.deepEqual(await control.send(new IconPacksRequest()), []);
		await assert.rejects(control.send(byPack), /Export changed/);
		await assert.rejects(control.send(query), /Export changed/);
	} finally {
		await hooks.shutdown.invoke();
	}
});
