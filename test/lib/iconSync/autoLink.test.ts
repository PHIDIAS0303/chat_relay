import {describe, expect, it, vi} from "vitest";
import {IconRegistry} from "../../../lib/iconRegistry.js";
import {additionsOf, catalog as emojiGroups, matches} from "../../../web/emojiCatalog.js";
import {gridTabs} from "../../../web/emojiLayout.js";
import {replay} from "../graphicsFixture.js";
import {
	admin, app, catalog, catalogIcons, directory, plate, serverId, setup, target, temporaryCatalog,
	tile, unit, withServer,
} from "./setup.js";

temporaryCatalog();
const copy = {category: "item", id: "copy"} as const;

describe("Automatic shared artwork links", () => {
	it("ignores remnants and explosions while linking the item and placed entity across restarts", async () => {
		const {engine, restart, registry, create} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		const original = await registry.read();
		catalog.publish(replay([
			tile("item", plate.id, "iron-plate"),
			tile("entity", "chest", "iron-plate", "container"),
			tile("entity", "chest-remnants", "iron-plate", "corpse"),
			tile("entity", "curved-rail-a-remnants", "iron-plate", "rail-remnants"),
			tile("virtual-signal", "signal-explosion", "shared"),
			tile("entity", "chest-explosion-base", "iron-plate", "explosion"),
			tile("entity", "laser-bubble", "iron-plate", "explosion"),
			tile("item", "chest-remnants", "shared"),
			tile("entity", "explosion-detector", "shared", "lamp"),
		]));
		for (const session of [engine, restart()]) {
			const [report] = await session.scan([target], undefined, "reconcile");
			expect(report.rows.map(row => row.id).sort()).toEqual([
				"chest", "chest-remnants", "explosion-detector", plate.id, "signal-explosion",
			]);
			expect(report.rows.find(row => row.id === plate.id)?.removal?.entries).toBe(2);
			const saved = await registry.read();
			expect(saved.bindings.map(b => b.id)).toEqual([plate.id, "chest"]);
			expect(saved.icons).toEqual(original.icons);
		}
		expect(create).toHaveBeenCalledOnce();
	});

	it("rejects a direct effect selection before reading pixels, even when its name is unusual", async () => {
		const source = replay([
			tile("item", plate.id, "iron-plate"),
			tile("entity", "laser-bubble", "iron-plate", "explosion"),
		]);
		catalog.publish(source);
		const {engine, create} = setup();
		const effect = {category: "entity", id: "laser-bubble"} as const;
		const report = await engine.doctor(target);
		expect(await engine.thumbnails(target, [effect], report.revision!, 64)).toEqual([null]);
		await expect(engine.plan(admin, 1, [plate, effect])).rejects.toThrow("Invalid icon reference");
		expect(source.getIcon).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
	});

	it("does not list an old effect as unused or use it to seed more links", async () => {
		const {engine, restart, registry} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		const old = await registry.read();
		Object.assign(old.bindings[0], {category: "entity", id: "chest-remnants"});
		await registry.write(old);
		catalog.publish(replay([
			tile("entity", "chest-remnants", "iron-plate", "corpse"),
			tile("item", "chest", "iron-plate"),
		]));
		const [report] = await restart().scan([1], undefined, "reconcile");
		expect(report.rows.map(row => row.id)).toEqual(["chest"]);
		expect(await registry.read()).toEqual(old);
	});

	it("fills old gaps within one pack on startup, publishes them and never writes twice", async () => {
		const {engine, restart, registry, create, list} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		const old = await registry.read();
		const fresh = restart();
		const write = vi.spyOn(IconRegistry.prototype, "write");
		await fresh.doctor(target);
		await fresh.doctor(1);
		await fresh.scan([1]);
		expect(write).not.toHaveBeenCalled();
		list.mockClear();
		const [report] = await fresh.scan([1, 1, 2], undefined, "reconcile");
		expect(list).toHaveBeenCalledOnce();
		expect(report.counts?.unchanged).toBe(3);
		const updated = await registry.read();
		expect(updated.icons).toEqual(old.icons);
		expect(updated.bindings).toHaveLength(3);
		expect(updated.bindings).toContainEqual(old.bindings[0]);
		expect(fresh.lookup(1, copy)).toEqual(fresh.lookup(1, plate));
		expect(fresh.lookup(1, copy)).toBeDefined();
		expect(fresh.lookup(2, copy)).toBeUndefined();
		expect(fresh.lookup(1, unit)).toBeUndefined();
		const after = restart();
		await after.scan([1], undefined, "reconcile");
		expect(after.lookup(1, copy)).toEqual(fresh.lookup(1, plate));
		expect(write).toHaveBeenCalledOnce();
		expect(create).toHaveBeenCalledOnce();
	});

	it("links new matches after a catalog change without replacing old links or adding placeholders", async () => {
		const {engine, registry} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate, unit])).id);
		const old = await registry.read();
		catalog.publish(replay([
			tile("item", plate.id, "iron-plate"), tile("item", unit.id, "iron-plate"),
			tile("entity", "new-chest", "iron-plate"), tile("item", "simple-entity-with-owner", "iron-plate"),
			tile("entity", "unrelated", "shared"),
		]));
		await engine.scan([1], undefined, "reconcile");
		const saved = await registry.read();
		expect(saved.bindings).toHaveLength(3);
		expect(saved.bindings).toEqual(expect.arrayContaining(old.bindings));
		expect(engine.lookup(1, {category: "entity", id: "new-chest"})).toEqual(engine.lookup(1, plate));
		expect(engine.lookup(1, unit)).toBeUndefined();
	});

	it("keeps changed art selectable when its old emoji disappears and the new image is installed", async () => {
		const {engine, registry, inventory, create} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate, unit])).id);
		const old = await registry.read();
		expect(inventory.map(entry => entry.name)).toEqual(["iron_plate", "processing_unit"]);
		inventory.pop();
		catalog.publish(replay([tile("item", plate.id, "iron-plate"), tile("item", unit.id, "iron-plate")]));
		const [report] = await engine.scan([target], undefined, "reconcile");
		expect(await registry.read()).toEqual(old);
		expect(engine.lookup(1, unit)).toBeUndefined();
		const [tab] = gridTabs(report, {packId: target.packId, revision: report.revision!, groups: [
			{id: "materials", label: "Materials", png: "", rows: [["item:iron-plate", "item:processing-unit"]]},
		]});
		for (const groups of [emojiGroups(report.rows), tab.rows.flat()]) {
			const available = groups.filter(group => matches(group, "available", "all", ""));
			expect(available.map(group => group.row.id)).toEqual([unit.id]);
			expect(additionsOf(available)).toMatchObject([{...unit, state: "changed", reusable: true}]);
		}
		await engine.apply(admin, (await engine.plan(admin, target, [unit])).id);
		expect(engine.lookup(1, unit)).toEqual(inventory[0]);
		expect(create).toHaveBeenCalledTimes(2);
	});

	it.each([true, false])("rejects duplicate app IDs before linking (usable first: %s)", async usable => {
		const {engine, registry, inventory, list} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		const old = await registry.read();
		list.mockResolvedValueOnce([{...inventory[0], usable}, {...inventory[0], usable: !usable}]);
		const [report] = await engine.scan([target], undefined, "reconcile");
		expect(await registry.read()).toEqual(old);
		expect(report.used).toBeNull();
		expect(engine.lookup(1, copy)).toBeUndefined();
		await engine.scan([target], undefined, "reconcile");
		expect(engine.lookup(1, copy)).toEqual(inventory[0]);
	});

	it("shows one read-only group per image when Discord is unavailable and restores the original IDs", async () => {
		const {engine, registry, list, create} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate, unit])).id);
		const saved = await registry.read();
		// Two previously distinct Discord emojis now share an image. Both must remain manageable.
		catalog.publish(replay([tile("item", plate.id, "iron-plate"), tile("item", unit.id, "iron-plate")]));
		const before = emojiGroups((await engine.doctor(target)).rows);
		expect(before.map(group => group.row.emojiId).sort()).toEqual(saved.icons.map(icon => icon.emojiId).sort());
		list.mockRejectedValueOnce(new Error("offline"));
		const offline = await engine.doctor(target);
		expect(offline.unique).toBe(1);
		const groups = emojiGroups(offline.rows);
		expect(groups).toHaveLength(1);
		expect(groups[0].row.state).toBe("unknown");
		expect(groups[0].members).toHaveLength(2);
		expect(additionsOf(groups)).toEqual([]);
		expect(groups[0].row.removal).toBeUndefined();
		expect(emojiGroups((await engine.doctor(target)).rows)).toEqual(before);
		expect(await registry.read()).toEqual(saved);
		expect(create).toHaveBeenCalledTimes(2);
	});

	it("requires a verified emoji and a current matching source object", async () => {
		const {engine, registry, inventory, list} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		const saved = await registry.read();
		list.mockRejectedValueOnce(new Error("offline"));
		await engine.scan([1], undefined, "reconcile");
		const name = inventory[0].name;
		inventory[0].name = "conflict";
		await engine.scan([1], undefined, "reconcile");
		inventory[0].name = name;
		inventory[0].usable = false;
		await engine.scan([1], undefined, "reconcile");
		inventory[0].usable = true;
		catalog.publish(replay(catalogIcons.filter(row => row.name !== plate.id)));
		await engine.scan([1], undefined, "reconcile");
		expect(await registry.read()).toEqual(saved);
	});

	it("waits for a pending rename to settle before using the emoji for another object", async () => {
		const {engine, registry} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		const saved = await registry.read();
		saved.icons[0].pendingName = "better_name";
		await registry.write(saved);
		await engine.scan([1], undefined, "reconcile");
		expect(await registry.read()).toEqual(saved);
		delete saved.icons[0].pendingName;
		await registry.write(saved);
		await engine.scan([1], undefined, "reconcile");
		expect(engine.lookup(1, copy)).toEqual(engine.lookup(1, plate));
	});

	it("keeps approved links usable when a write fails and retries the missing ones", async () => {
		const {engine, restart, registry} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		vi.spyOn(IconRegistry.prototype, "write").mockRejectedValueOnce(new Error("disk full"));
		const fresh = restart();
		await fresh.scan([1], undefined, "reconcile");
		expect((await registry.read()).bindings).toHaveLength(1);
		expect(fresh.lookup(1, plate)).toBeDefined();
		expect(fresh.lookup(1, copy)).toBeUndefined();
		await fresh.scan([1], undefined, "reconcile");
		expect(fresh.lookup(1, copy)).toEqual(fresh.lookup(1, plate));
	});

	it("keeps server and application links separate even at capacity", async () => {
		const {engine, registry, upload, server} = withServer();
		await engine.apply(admin, (await engine.plan(admin, target, [plate], serverId)).id);
		server.used = server.capacity;
		await engine.scan([1], undefined, "reconcile");
		await engine.scan([1], serverId, "reconcile");
		expect((await new IconRegistry(directory, app, serverId).read()).bindings).toHaveLength(3);
		expect((await registry.read()).bindings).toEqual([]);
		expect(engine.lookup(1, copy, serverId)).toEqual(server.emojis[0]);
		expect(engine.lookup(1, copy)).toBeUndefined();
		expect(upload).toHaveBeenCalledOnce();
	});
});
