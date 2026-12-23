// Optional local test across both built plugins. CI uses the asset library alone.
import assert from "node:assert/strict";
import {mkdir, mkdtemp, readFile, rm} from "node:fs/promises";
import {AssetLibrary} from "@solarcloud7/clusterio-asset-library";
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

const checkout = process.env.GRAPHICS_CHECKOUT && resolve(process.env.GRAPHICS_CHECKOUT);
assert.ok(checkout, "Set GRAPHICS_CHECKOUT to the Clusterio Graphics checkout");
const graphicsFile = name => pathToFileURL(resolve(checkout, name)).href;
const {describePack} = await import(graphicsFile("packages/plugin/pack.js"));
const {buildTestPublication, serializeFixture} = await import(graphicsFile("test/fixtures/open-chat-relay.mjs"));

test("both plugins use the same synthetic fixture as a fresh Graphics export", async () => {
	const fixture = "test/fixtures/chat-relay-v1.json";
	const expected = await readFile(new URL(`../${fixture}`, import.meta.url), "utf8");
	assert.equal(await readFile(resolve(checkout, fixture), "utf8"), expected);
	assert.equal(await serializeFixture(), expected);
});

test("both controller plugins exchange a validated catalog and serve a scoped preview over a virtual link", async t => {
	const directory = await mkdtemp(join(tmpdir(), "relay-controllers-"));
	const cwd = process.cwd();
	t.after(async () => {
		process.chdir(cwd);
		await rm(directory, {recursive: true, force: true});
	});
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
	const pack = new lib.ModPack();
	Object.assign(pack, {id: 42, name: "Synthetic", factorioVersion: "2.1.25"});
	pack.mods.set("base", {name: "base", version: pack.factorioVersion, enabled: true});
	const other = new lib.ModPack();
	other.id = 43;
	other.factorioVersion = pack.factorioVersion;
	other.mods = new Map(pack.mods);
	const output = join(directory, "graphics", "principal");
	await mkdir(output, {recursive: true});
	process.chdir(directory);
	const [a, b] = lib.VirtualConnector.makePair(new lib.Address(lib.Address.control, 1),
		new lib.Address(lib.Address.controller, 0));
	const control = new lib.Link(a);
	const server = new lib.Link(b);
	control.validateSent = true;
	server.validateSent = true;
	const diagnostic = t.diagnostic.bind(t);
	const logger = {verbose() {}, info() {}, warn: diagnostic, error: diagnostic, child() { return this; }};
	const hooks = new ControllerHooks(logger);
	const instances = new Map([[1, {id: 1, status: "stopped", config: new lib.InstanceConfig("controller")}]]);
	const modPacks = new Map([[pack.id, pack], [other.id, other]]);
	const controller = {
		hooks, config, instances, modPacks, wsServer: {hostConnections: new Map()},
		handle: server.handle.bind(server),
	};
	const {loaded} = await lib.PluginLoader.load({
		type: "controller", installed: infos, load: infos, logger, context: {controller},
	});
	try {
		const provider = loaded.get(infos.find(info => info.name === "graphics"));
		await t.waitFor(() => assert.equal(provider.status(pack.id).state, "waiting"));
		await buildTestPublication(output, describePack(pack));
		await hooks.modPacksUpdated.invoke([pack]);
		await t.waitFor(() => assert.ok(provider.status(pack.id).available));
		const assets = await AssetLibrary.connect({controller, plugins: {
			checkEnabled: name => name === "graphics", waitFor: async () => provider,
		}});
		const source = assets.principal();
		assert.equal(provider.catalog(other.id), undefined);
		assert.deepEqual(await assets.forPack(other.id).getInventory(["item"]), []);
		const reader = await source.snapshot();
		const rows = await reader.getInventory(["item"]);
		assert.equal(rows.length, 3);
		assert.equal(new Set(rows.map(row => row.digest)).size, 2);
		const preview = await control.send(new ImageExportRequest());
		assert.equal(preview.achievements, 1);
		assert.equal(preview.research, 1);
		const report = await control.send(new IconDoctorRequest(1));
		assert.equal(report.applicationId, null);
		assert.equal(report.usable, 8);
		assert.equal("sheet" in report, false);
		assert.deepEqual(report.qualities, []);
		const query = new IconThumbnailsRequest(1, report.revision, [
			{category: "item", id: "iron-plate"},
			{category: "space-location", id: "nauvis"},
			{category: "entity", id: "spidertron"},
			{category: "virtual-signal", id: "shared"},
			{category: "fluid", id: "shared"},
		]);
		const icons = await control.send(query);
		const pixels = icons.map(icon => PNG.sync.read(Buffer.from(icon, "base64")));
		assert.deepEqual(pixels.map(tile => tile.width), [32, 32, 32, 32, 32]);
		assert.deepEqual(pixels.map(tile => tile.data[31 * 32 * 4]), [40, 120, 90, 80, 60]);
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
		// A broken, unrelated export must neither replace nor invalidate a reviewed catalog.
		pack.exportManifest = {assets: {
			metadata: `metadata.${"d".repeat(40)}.json`,
			spritesheet: `spritesheet.${"e".repeat(40)}.png`,
		}};
		await hooks.modPacksUpdated.invoke([pack]);
		reader.assertCurrent();
		assert.equal((await source.snapshot()).identity, reader.identity);
		assert.equal((await control.send(new PackIconDoctorRequest(pack.id))).revision, report.revision);
		assert.deepEqual(await control.send(byPack), icons);
		pack.settings.startup.set("example", {value: true});
		await hooks.modPacksUpdated.invoke([pack]);
		assert.equal(provider.status(pack.id).available, false);
		assert.throws(() => reader.assertCurrent(), /Stale/);
		await assert.rejects(control.send(byPack), /Export changed/);
		assert.deepEqual(await control.send(new IconPacksRequest()), []);
		const restored = await source.snapshot();
		assert.equal(await restored.getIcon({category: "item", name: "iron-plate"}), undefined);
		pack.isDeleted = true;
		await hooks.modPacksUpdated.invoke([pack]);
		assert.throws(() => restored.assertCurrent(), /Stale/);
		await assets.close();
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
