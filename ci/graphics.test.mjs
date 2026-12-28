// Optional local test across both built plugins and the asset service. CI uses the asset library alone.
import assert from "node:assert/strict";
import {hash} from "node:crypto";
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {AssetLibrary, pixelDigestV1} from "@solarcloud7/clusterio-asset-library";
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
assert.ok(checkout, "Set GRAPHICS_CHECKOUT to a checkout of the Clusterio Asset Library");
const graphicsFile = name => pathToFileURL(resolve(checkout, name)).href;
const {listen, openService} = await import(graphicsFile("packages/service/src/index.js"));
const {fixtureSources, serializeFixture} = await import(graphicsFile("test/fixtures/open-chat-relay.mjs"));
const {emitDump, installation} = await import(graphicsFile("test/fixtures/installation.mjs"));

/** A running service with a registered client. Only the Factorio process is simulated. */
async function startService(t) {
	const {dir, client, executable, game} = await installation(t);
	const {path, prototypes, categories} = await fixtureSources(dir);
	// A floating badge crosses the nominal square, like a productivity technology.
	const base = new PNG({width: 256, height: 256});
	base.data.fill(255);
	await writeFile(join(client, "data/base/graphics/icons/research.png"), PNG.sync.write(base));
	prototypes.technology["mining-productivity-3"] = {icons: [
		{icon: "__base__/graphics/icons/research.png", icon_size: 256},
		{...prototypes.technology["mining-productivity"], icon_size: 128, scale: 0.5, shift: [50, 50], floating: true},
	]};
	const [, badge] = prototypes.recipe.layered.icons;
	prototypes["item-group"] = {custom: {icons: [prototypes.technology["mining-productivity"], badge]}};
	prototypes["item-subgroup"] = {plates: {group: "custom"}};
	prototypes.item["iron-plate"] = {...prototypes.item["iron-plate"], subgroup: "plates"};
	const subkeys = Object.entries(categories)
		.map(([name, types]) => ({name, values: Object.keys(types).map(type => ({name: type}))}));
	await writeFile(join(client, "doc-html", "runtime-api.json"), JSON.stringify({
		application_version: game, defines: [{name: "prototypes", subkeys}],
	}));
	const service = await openService({
		directory: join(dir, "store"), run: (_binary, _args, {cwd}) => emitDump(cwd, prototypes),
	});
	const http = await listen(service, {readToken: "reader", controllerToken: "controller"});
	let open = true;
	const stop = async () => {
		if (!open) { return; }
		open = false;
		await http.close();
		await service.close();
	};
	t.after(stop);
	await service.importInstallation({game, directory: client, executable});
	return {game, url: http.url, stop, sample: path};
}

test("both plugins use the same synthetic fixture as a fresh Graphics export", async () => {
	const fixture = "test/fixtures/chat-relay-v1.json";
	const expected = await readFile(new URL(`../${fixture}`, import.meta.url), "utf8");
	assert.equal(await readFile(resolve(checkout, fixture), "utf8"), expected);
	assert.equal(await serializeFixture(), expected);
});

test("both controller plugins serve previews from the asset service over a virtual link", async t => {
	const assetService = await startService(t);
	const directory = await mkdtemp(join(tmpdir(), "relay-controllers-"));
	const cwd = process.cwd();
	t.after(async () => {
		process.chdir(cwd);
		delete process.env.FACTORIO_ASSET_CONTROLLER_TOKEN;
		await rm(directory, {recursive: true, force: true});
	});
	const infos = await lib.loadPluginInfos(new Map([
		["chat_relay", resolve(import.meta.dirname, "..")],
		["asset_library", resolve(checkout, "packages/plugin")],
	]));
	assert.equal(infos.length, 2);
	lib.addPluginConfigFields(infos);
	lib.registerPluginMessages(infos);
	lib.registerPluginPermissions(infos);
	const config = new lib.ControllerConfig("controller");
	config.set("controller.database_directory", directory);
	config.set("controller.default_mod_pack_id", 42);
	config.set("asset_library.service_url", assetService.url);
	process.env.FACTORIO_ASSET_CONTROLLER_TOKEN = "controller";
	const pack = new lib.ModPack();
	Object.assign(pack, {id: 42, name: "Synthetic", factorioVersion: assetService.game});
	pack.mods.set("base", {name: "base", version: pack.factorioVersion, enabled: true});
	const sample = {name: "sample", version: "1.0.0", sha1: hash("sha1", await readFile(assetService.sample))};
	pack.mods.set(sample.name, {...sample, enabled: true});
	const modsDirectory = join(directory, "mods");
	await mkdir(modsDirectory);
	await copyFile(assetService.sample, join(modsDirectory, "sample_1.0.0.zip"));
	const other = new lib.ModPack();
	other.id = 43;
	other.factorioVersion = pack.factorioVersion;
	other.mods = new Map(pack.mods);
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
		// Asset Library registers its own dashboard subscriptions even with no page open.
		subscriptions: {handle() {}, broadcast() {}},
		modStore: new lib.ModStore(modsDirectory, new Map([["sample_1.0.0.zip", sample]])),
		handle: server.handle.bind(server),
	};
	const {loaded} = await lib.PluginLoader.load({
		type: "controller", installed: infos, load: infos, logger, context: {controller},
	});
	try {
		const provider = loaded.get(infos.find(info => info.name === "asset_library"));
		const published = () => t.waitFor(() => {
			const status = provider.status(pack.id);
			assert.ok(status.available, status.detail);
		}, {timeout: 20_000});
		await published();
		const assets = await AssetLibrary.connect({controller, plugins: {
			checkEnabled: name => name === "asset_library", waitFor: async () => provider,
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
		assert.equal(preview.research, 2);
		const tech = {type: "technology", name: "mining-productivity-3"};
		const row = (await reader.getInventory(["technology"])).find(r => r.name === tech.name);
		const native = await reader.getNativeIcon(tech);
		const [capped] = await reader.getIcons([tech]);
		assert.equal(capped.width, 128);
		assert.equal(pixelDigestV1(PNG.sync.read(await capped.toPNG())), row.digest);
		assert(native.width > 256 && native.width === native.height);
		assert.notEqual(native.digest, row.digest);
		const bytes = await native.toPNG();
		reader.assertCurrent();
		assert.equal(pixelDigestV1(PNG.sync.read(bytes)), native.digest);
		assert.equal(preview.researchIcon, bytes.toString("base64"));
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
		assert.equal(report.layout, undefined);
		assert.equal(direct.layout.packId, pack.id);
		assert.equal(direct.layout.revision, report.revision);
		const [tab] = direct.layout.groups;
		assert.equal(tab.id, "custom");
		assert.deepEqual(tab.rows, [["item:iron-plate"]]);
		assert.equal(PNG.sync.read(Buffer.from(tab.png, "base64")).width, 128);
		const grid = new IconThumbnailsRequest({packId: pack.id}, direct.revision, query.selection, 64);
		const large = await control.send(grid);
		assert.deepEqual(large.map(icon => PNG.sync.read(Buffer.from(icon, "base64")).width), [64, 64, 64, 64, 64]);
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
		// Changed settings withdraw the reviewed artwork until the service has resolved them.
		assert.throws(() => reader.assertCurrent(), /Stale/);
		await assert.rejects(reader.getNativeIcon(tech), {code: "STALE"});
		await assert.rejects(control.send(byPack), /Export changed/);
		await published();
		const restored = await source.snapshot();
		assert.notEqual(restored.identity, reader.identity);
		const renewed = await control.send(new PackIconDoctorRequest(pack.id));
		assert.notEqual(renewed.revision, report.revision);
		await assert.rejects(control.send(byPack), /Export changed/);
		const again = new IconThumbnailsRequest({packId: pack.id}, renewed.revision, query.selection);
		assert.deepEqual(await control.send(again), icons);
		// An outage leaves the review open. Only the images it still has to read are unavailable.
		await assetService.stop();
		await assert.rejects(restored.getIcon({category: "achievement", name: "first-step"}));
		restored.assertCurrent();
		assert.ok(provider.status(pack.id).available);
		pack.isDeleted = true;
		await hooks.modPacksUpdated.invoke([pack]);
		assert.throws(() => restored.assertCurrent(), /Stale/);
		await assets.close();
		const removed = await control.send(new ImageExportRequest());
		assert.equal(removed.achievements, 0);
		assert.equal(removed.research, 0);
		assert.deepEqual(await control.send(new IconPacksRequest()), []);
		await assert.rejects(control.send(again), /Export changed/);
		await assert.rejects(control.send(query), /Export changed/);
	} finally {
		await hooks.shutdown.invoke();
	}
});
