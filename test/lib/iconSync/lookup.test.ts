import {describe, expect, it, vi} from "vitest";
import {IconRegistry, type IconRef} from "../../../lib/iconRegistry.js";
import {publishing, replay} from "../graphicsFixture.js";
import {
	admin, catalog, catalogIcons, pilot, plate, replaceCatalog, setup, temporaryCatalog, tile, unit,
} from "./setup.js";

temporaryCatalog();

describe("Application emoji registry and synchronization", () => {
	it("looks up only the current pack and bot without any Discord requests or registry writes", async () => {
		const {engine, state, create, list, registry} = setup();
		const plan = await engine.plan(admin, 1, [plate]);
		await engine.apply(admin, plan.id);
		create.mockClear();
		list.mockClear();
		const before = await registry.read();
		expect(engine.lookup(1, plate)).toBeDefined();
		expect(engine.lookup(2, plate)).toBeUndefined();
		expect(engine.lookup(1, {category: "quality", id: "legendary"})).toBeUndefined();
		// Changing the unrelated Clusterio export cannot invalidate the approved catalog.
		state.pack.exportManifest = {assets: {metadata: "changed", spritesheet: "changed"}};
		expect(engine.lookup(1, plate)).toBeDefined();
		state.session = {...state.session, generation: Symbol("new bot")};
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(list).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
		expect(await registry.read()).toEqual(before);
	});

	it("only reads on boot and recovery, even with an interrupted upload and a different bot", async () => {
		const {engine, state, restart, create, list, registry} = setup();
		const plan = await engine.plan(admin, 1, [plate]);
		await engine.apply(admin, plan.id);
		const saved = engine.lookup(1, plate);
		expect(saved).toBeDefined();
		create.mockRejectedValueOnce(new Error("interrupted"));
		const next = await engine.plan(admin, 1, [unit]);
		await expect(engine.apply(admin, next.id)).rejects.toThrow("interrupted");
		const journal = await registry.read();
		expect(journal.icons.some(icon => icon.emojiId === null)).toBe(true);
		const write = vi.spyOn(IconRegistry.prototype, "write");
		create.mockClear();
		const fresh = restart();
		list.mockRejectedValueOnce(new Error("unreachable"));
		await fresh.scan([1]);
		expect(fresh.lookup(1, plate)).toBeUndefined();
		await fresh.scan([1]);
		expect(fresh.lookup(1, plate)).toEqual(saved);
		expect(fresh.lookup(1, unit)).toBeUndefined();
		state.session = {...state.session, applicationId: "234567890123456789", generation: Symbol("other bot")};
		await fresh.scan([1]);
		expect(fresh.lookup(1, plate)).toBeUndefined();
		expect(await registry.read()).toEqual(journal);
		expect(write).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
	});

	it("revalidates identical exports, detects changed pixels and retains removed prototypes", async () => {
		const {engine, create, registry} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, pilot)).id);
		const saved = await registry.read();
		catalog.publish(replay(catalogIcons));
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect((await engine.doctor(1)).counts?.unchanged).toBe(3);
		expect(engine.lookup(1, plate)).toBeDefined();
		catalog.publish(replay([tile("item", plate.id, "shared")]));
		expect(await engine.doctor(1)).toMatchObject({
			exitCode: 1, counts: {changed: 1, unused: 2, unavailable: 0}, creates: 0,
		});
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(await registry.read()).toEqual(saved);
		expect(create).toHaveBeenCalledTimes(3);
	});

	it("keeps a reused binding live after approval of an identical re-export", async () => {
		const {engine, create} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		catalog.publish(replay(catalogIcons));
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		expect(create).toHaveBeenCalledOnce();
		expect(engine.lookup(1, plate)).toBeDefined();
	});

	it("shares pixels across prototypes and packs, keeps both mappings and ignores unavailable tiles", async () => {
		const {engine, create, state} = setup();
		const alias: IconRef = {category: "space-location", id: "copy"};
		const plan = await engine.plan(admin, 1, [plate, alias, {category: "item", id: "no-icon"}]);
		expect(plan.rows.map(row => row.action)).toEqual(["create", "reuse", "unavailable"]);
		await engine.apply(admin, plan.id);
		const second = await engine.plan(admin, 2, [plate]);
		expect(second.creates).toBe(0);
		await engine.apply(admin, second.id);
		expect(create).toHaveBeenCalledOnce();
		expect(engine.lookup(1, alias)?.id).toBeTruthy();
		expect(engine.lookup(1, alias)).toEqual(engine.lookup(2, plate));
		state.pack.isDeleted = true;
		expect(engine.lookup(1, alias)).toBeUndefined();
		expect(engine.lookup(2, plate)).toBeDefined();
	});

	it("restores approved bindings after a restart unless the catalog shows different pixels", async () => {
		const {engine, restart, create} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate, unit])).id);
		const next = restart();
		catalog.publish(replay([tile("item", plate.id, "shared"), tile("item", unit.id, "shared")]));
		await next.scan([1]);
		expect(next.lookup(1, plate)).toBeUndefined();
		expect(next.lookup(1, unit)).toBeDefined();
		catalog.publish();
		expect(next.lookup(1, unit)).toBeUndefined();
		await next.scan([1]);
		expect(next.lookup(1, plate)).toBeDefined();
		expect(next.lookup(1, unit)).toBeDefined();
		expect(create).toHaveBeenCalledTimes(2);
	});

	it("keeps other packs without a catalog working when only one pack is checked", async () => {
		const {engine, restart, state} = setup();
		await engine.apply(admin, (await engine.plan(admin, 2, [plate])).id);
		replaceCatalog(publishing(replay(catalogIcons), [77]));
		const fresh = restart();
		await fresh.scan([{packId: 77}]);
		expect(fresh.lookup(2, plate)).toMatchObject({name: "iron_plate"});
		expect(fresh.lookup(1, plate)).toBeUndefined();
		expect(state.session.create).toHaveBeenCalledOnce();
	});

	it("does not bring back a changed emoji when only another pack is checked", async () => {
		const {engine} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		const replacement = [tile("item", plate.id, "nauvis"), tile("item", unit.id, "shared")];
		catalog.publish(replay(replacement));
		await engine.doctor(1);
		expect(engine.lookup(1, plate)).toBeUndefined();
		catalog.publish(replay(replacement));
		await engine.doctor(2);
		expect(engine.lookup(1, plate)).toBeUndefined();
	});

	it("stops using an emoji as soon as its pack is deleted", async () => {
		const {engine, restart, state} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		replaceCatalog(publishing(replay(catalogIcons), []));
		const fresh = restart();
		await fresh.scan([1]);
		expect(fresh.lookup(1, plate)).toBeDefined();
		state.pack.isDeleted = true;
		expect(fresh.lookup(1, plate)).toBeUndefined();
	});

	it("isolates applications and fails closed when inventory disappears", async () => {
		const {engine, state, list} = setup();
		const plan = await engine.plan(admin, 1, [plate]);
		await engine.apply(admin, plan.id);
		list.mockRejectedValueOnce(new Error("offline"));
		expect(await engine.scan([1])).toMatchObject([{counts: null, remaining: null, exitCode: 2}]);
		expect(engine.lookup(1, plate)).toBeUndefined();
		await engine.scan([1]);
		expect(engine.lookup(1, plate)).toBeDefined();
		state.session = {...state.session, applicationId: "111111111111111111", generation: Symbol("other app")};
		expect(engine.lookup(1, plate)).toBeUndefined();
		await engine.scan([1]);
		expect(engine.lookup(1, plate)).toBeUndefined();
	});

	it("drops stale bindings and never overwrites renamed emojis", async () => {
		const {engine, inventory, create} = setup();
		const plan = await engine.plan(admin, 1, [plate]);
		await engine.apply(admin, plan.id);
		expect(engine.lookup(1, plate)).toBeDefined();
		vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600_000);
		expect(engine.lookup(1, plate)).toBeUndefined();
		inventory[0].name = "manually_renamed";
		const review = await engine.plan(admin, 1, [plate]);
		expect(review.rows[0].action).toBe("conflict");
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(create).toHaveBeenCalledOnce();
	});
});
