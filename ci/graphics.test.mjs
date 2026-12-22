// Optional local test across both built plugins. CI uses the asset library alone.
import assert from "node:assert/strict";
import {hash} from "node:crypto";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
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
assert.ok(checkout, "Set GRAPHICS_CHECKOUT to the Clusterio Graphics checkout");
const graphicsFile = name => pathToFileURL(resolve(checkout, name)).href;
const {buildFixture, serializeFixture} = await import(graphicsFile("test/fixtures/open-chat-relay.mjs"));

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
	const pack = {
		id: 42, name: "Synthetic", mods: new Map(), factorioVersion: "2.0.0",
		exportManifest: {assets: {
			defines: `defines.${"a".repeat(40)}.json`, prototypes: `prototypes.${"b".repeat(40)}.json`,
		}},
	};
	const output = join(directory, "graphics", String(pack.id));
	await mkdir(output, {recursive: true});
	// The controller reads standard assets relative to its process directory.
	process.chdir(directory);
	const fixture = JSON.parse(await readFile(resolve(checkout, "test/fixtures/chat-relay-v1.json")));
	await mkdir("static");
	const {metadata, png} = fixture.legacy;
	metadata.item.push({...metadata.item[0], name: "standard-only"});
	const standard = {};
	for (const [name, bytes, ext] of [
		["metadata", Buffer.from(JSON.stringify(metadata)), "json"],
		["spritesheet", Buffer.from(png, "base64"), "png"],
	]) {
		standard[name] = `${name}.${hash("sha1", bytes)}.${ext}`;
		await writeFile(join("static", standard[name]), bytes);
	}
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
		await t.waitFor(() => assert.equal(provider.status(pack.id).state, "waiting"));
		await buildFixture(output, {packId: pack.id, revision: provider.status(pack.id).revision});
		await hooks.modPacksUpdated.invoke([pack]);
		await t.waitFor(() => assert.ok(provider.status(pack.id).available));
		const assets = await AssetLibrary.connect({controller, plugins: {
			checkEnabled: name => name === "graphics", waitFor: async () => provider,
		}});
		const source = assets.forPack(pack.id);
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
		assert.equal(report.sheet, null);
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
		Object.assign(pack.exportManifest.assets, standard);
		await hooks.modPacksUpdated.invoke([pack]);
		assert.throws(() => reader.assertCurrent(), /Stale/);
		await assert.rejects(control.send(byPack), /Export changed/);
		const mixed = await source.snapshot();
		assert.notEqual(mixed.identity, reader.identity);
		assert.equal((await mixed.getIcon({category: "item", name: "iron-plate"})).source, "enhanced");
		assert.equal((await mixed.getIcon({category: "item", name: "standard-only"})).source, "standard");
		const fallback = await control.send(new PackIconDoctorRequest(pack.id));
		assert.equal(fallback.usable, 9);
		const queryMixed = new IconThumbnailsRequest({packId: pack.id}, fallback.revision,
			[{category: "item", id: "standard-only"}, ...query.selection]);
		const mixedImages = await control.send(queryMixed);
		assert.deepEqual(mixedImages.slice(1), icons);
		const standardImage = await mixed.getIcon({type: "item", name: "standard-only"});
		// Thumbnail compositing clears invisible RGB under fully transparent pixels.
		assert.equal(pixelDigestV1(PNG.sync.read(Buffer.from(mixedImages[0], "base64"))),
			pixelDigestV1({width: 32, height: 32, data: await standardImage.toRGBA()}));
		// Losing enhanced publication must invalidate the old selection even though
		// Clusterio's ordinary sheet is unchanged and the pack still exists.
		delete pack.exportManifest.assets.defines;
		await hooks.modPacksUpdated.invoke([pack]);
		assert.equal(provider.status(pack.id).available, false);
		assert.throws(() => mixed.assertCurrent(), /Stale/);
		await assert.rejects(control.send(queryMixed), /Export changed/);
		const plain = await control.send(new PackIconDoctorRequest(pack.id));
		assert.equal(plain.sheet, standard.spritesheet);
		assert.equal(plain.usable, 3);
		assert.notEqual(plain.revision, fallback.revision);
		const restored = await source.snapshot();
		assert.equal((await restored.getIcon({category: "item", name: "iron-plate"})).source, "standard");
		assert.equal(await restored.getIcon({category: "item", name: "plate-alias"}), undefined);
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
