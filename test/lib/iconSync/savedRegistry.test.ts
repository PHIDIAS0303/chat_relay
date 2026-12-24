import {readFile, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {describe, expect, it} from "vitest";
import {IconRegistry} from "../../../lib/iconRegistry.js";
import {emojiName} from "../../../lib/iconTiles.js";
import {replay} from "../graphicsFixture.js";
import {
	admin, app, catalog, catalogIcons, directory, elsewhere, lookup, pack, pilot, plate, serverId, setup, target,
	temporaryCatalog, tile, unit, variant, withServer,
} from "./setup.js";

temporaryCatalog();

describe("Application emoji registry and synchronization", () => {
	it("keeps legacy hidden bindings usable only while the artwork still matches", async () => {
		const hidden = {...plate, id: "simple-entity-with-force"};
		catalog.publish(replay([...catalogIcons, tile("item", hidden.id, "iron-plate")]));
		const {engine, registry, inventory, restart} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		const data = await registry.read();
		data.bindings.push({...data.bindings[0], ...hidden});
		await registry.write(data);
		const next = restart();
		const report = await next.doctor({packId: 77});
		expect(report.rows.some(row => row.id === hidden.id)).toBe(false);
		expect(report.rows.find(row => row.id === plate.id)?.removal?.entries).toBe(2);
		expect(next.lookup(1, hidden)).toEqual(inventory[0]);
		catalog.publish(replay([...catalogIcons, tile("item", hidden.id, "shared")]));
		const changed = restart();
		await changed.doctor({packId: 77});
		expect(changed.lookup(1, hidden)).toBeUndefined();
		expect(await registry.read()).toEqual(data);
	});

	it("rejects corrupt state without overwriting it", async () => {
		const {engine, create} = setup();
		const path = join(directory, `chat-relay-icons-${app}.json`);
		await writeFile(path, "damaged");
		await expect(engine.plan(admin, 1, pilot)).rejects.toThrow("registry");
		expect(await readFile(path, "utf8")).toBe("damaged");
		expect(create).not.toHaveBeenCalled();
	});
});

describe("Server emoji synchronization", () => {
	it.each([undefined, serverId])("preserves old badges but uses only base bindings on destination %s", async id => {
		const {engine, restart, inventory, server, create, upload} = withServer();
		const registry = new IconRegistry(directory, app, id);
		const old = await registry.read();
		const revision = (await engine.doctor(target, id)).revision!;
		const images = lookup();
		await images.prepare(pack);
		const [art] = await images.selection(pack, [variant], revision);
		const digest = art.digest!;
		const name = id ? `legendary_unit_${digest.slice(0, 8)}` : emojiName(digest);
		const emoji = {id: "888888888888888888", name};
		(id ? server.emojis : inventory).push(emoji);
		if (id) { server.used += 1; }
		old.icons.push({digest, emojiId: emoji.id, ...(id && {name})});
		old.bindings.push(
			{packId: pack.id, ...variant, digest, revision},
			{packId: pack.id, category: "quality", id: "legendary", digest, revision},
		);
		await registry.write(old);
		const next = restart();
		await next.scan([1], id);
		expect(next.lookup(1, variant, id)).toBeUndefined();
		expect(next.lookup(1, {category: "quality", id: "legendary"}, id)).toBeUndefined();
		const before = await next.doctor(target, id);
		expect(before).toMatchObject({qualities: [], usable: 5, used: id ? 49 : 1, counts: {unused: 0, new: 5}});
		expect(before.rows).toHaveLength(5);
		expect(before.rows.every(row => !row.quality && row.category !== "quality")).toBe(true);
		expect(await registry.read()).toEqual(old);

		const review = await next.plan(admin, target, [unit], id);
		expect(review.creates).toBe(1);
		// Planning also renews the cache, without comparing each binding to the export.
		expect(next.lookup(1, variant, id)).toBeUndefined();
		expect(next.lookup(1, {category: "quality", id: "legendary"}, id)).toBeUndefined();
		await next.apply(admin, review.id);
		expect((await next.doctor(target, id)).counts).toMatchObject({unchanged: 1, unused: 0});
		const base = next.lookup(1, unit, id);
		expect(base).toBeDefined();
		expect(base).not.toEqual(emoji);
		expect(next.lookup(1, variant, id)).toEqual(base);
		expect(next.lookup(1, {...unit, quality: "modded"}, id)).toEqual(base);
		expect(create).toHaveBeenCalledTimes(id ? 0 : 1);
		expect(upload).toHaveBeenCalledTimes(id ? 1 : 0);
		const after = await registry.read();
		expect(after.bindings.slice(0, 2)).toEqual(old.bindings);
		expect(after.icons[0]).toEqual(old.icons[0]);
	});

	it("rejects unsafe filenames and foreign registries without crossing server or bot boundaries", async () => {
		const {engine, listServer, state} = withServer();
		expect(() => new IconRegistry(directory, app, "../bad")).toThrow();
		await engine.apply(admin, (await engine.plan(admin, target, [plate], serverId)).id);
		const file = join(directory, `chat-relay-icons-${app}-${serverId}.json`);
		const data = await readFile(file, "utf8");
		await writeFile(`${file}.backup`, data);
		await writeFile(join(directory, `chat-relay-icons-${elsewhere}-${serverId}.json`), data);
		expect(await engine.registeredServers()).toEqual([serverId]);
		await writeFile(file, JSON.stringify({...JSON.parse(data), serverId: elsewhere}));
		await expect(engine.plan(admin, target, [plate], serverId)).rejects.toThrow("registry");
		state.session = {...state.session, applicationId: "423456789012345678", generation: Symbol("other app")};
		listServer.mockClear();
		expect(await engine.registeredServers()).toEqual([]);
		expect(listServer).not.toHaveBeenCalled();
	});
});
