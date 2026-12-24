import {readdir} from "node:fs/promises";
import {Address, CommandTree, MessageRequest} from "@clusterio/lib";
import {Check as matches} from "@sinclair/typebox/value";
import {describe, expect, it, vi} from "vitest";
import register from "../../../ctl.js";
import {
	IconPacksRequest, IconThumbnailsRequest, PackIconDoctorRequest, PlanIconSyncRequest, plugin,
} from "../../../index.js";
import {IconRegistry, type IconRef} from "../../../lib/iconRegistry.js";
import {formatDoctor, IconDoctorRequest, IconReportSchema} from "../../../lib/iconReport.js";
import {checkedUser, ctlContext, runCommand} from "../../fakes.js";
import {replay} from "../graphicsFixture.js";
import {
	admin, catalog, catalogIcons, directory, pack, pilot, planet, plate, setup, temporaryCatalog, tile, unit,
} from "./setup.js";

temporaryCatalog();

describe("Application emoji registry and synchronization", () => {
	it("plans a single slot for aliases and reuses the installed image for another reference", async () => {
		const {engine} = setup();
		const target = {packId: 77};
		const aliases = [plate, {...plate, id: "copy"}];
		const plan = await engine.plan(admin, target, aliases);
		expect(plan.creates).toBe(1);
		await engine.apply(admin, plan.id);
		const report = await engine.doctor(target);
		expect(report.rows.find(row => row.category === "space-location" && row.id === "copy")?.reusable).toBe(true);
		expect((await engine.plan(admin, target, [{...planet, id: "copy"}])).creates).toBe(0);
	});

	it("excludes only placeholder items before grouping useful aliases and planning uploads", async () => {
		const excluded = ["simple-entity-with-force", "simple-entity-with-owner"];
		const extra = [...excluded, "steel-chest", "steam-engine", "burner-generator"].map(name => (
			tile("item", name, name === "steel-chest" || excluded.includes(name) ? "nauvis" : "iron-plate")
		));
		catalog.publish(replay([...catalogIcons, ...extra]));
		const {engine, create} = setup();
		const target = {packId: 77};
		const report = await engine.doctor(target);
		const ids = report.rows.map(row => row.id);
		expect(ids).toContain("steel-chest");
		for (const id of excluded) {
			expect(ids).not.toContain(id);
			for (const category of ["item", "space-location", "entity", "fluid", "virtual-signal"] as const) {
				expect(() => engine.plan(admin, target, [{category, id}])).toThrow("Invalid icon reference");
			}
		}
		const shared = report.rows.filter(row => ["steam-engine", "burner-generator"].includes(row.id));
		expect(shared).toHaveLength(2);
		expect(shared[0].imageGroup).toBeDefined();
		expect(shared[1].imageGroup).toBe(shared[0].imageGroup);
		expect(create).not.toHaveBeenCalled();
	});

	it("pins an instance report and review to its pack even when another has identical art", async () => {
		const {engine, state, create} = setup();
		const report = await engine.doctor(1);
		expect(report).toMatchObject({instanceId: 1, packId: 77});
		expect(formatDoctor(report)).toContain("Instance 1");
		const plan = await engine.plan(admin, 1, [plate]);
		state.pack = {...state.pack, id: 88};
		expect((await engine.doctor(1)).packId).toBe(88);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Stale icon review");
		expect(create).not.toHaveBeenCalled();
	});

	it("requires pack list access for pack reads and review, without requiring instance access", () => {
		const checkPermission = vi.fn();
		const user = checkedUser({checkPermission});
		const scope = {packId: 77};
		const message = new MessageRequest(1, new Address(Address.control, 1),
			new Address(Address.controller, 0), "test", scope);
		const permissions = [["core.controller.get_config"], ["core.mod_pack.list"], ["chat_relay.channel.check"]];
		for (const request of [IconPacksRequest, PackIconDoctorRequest, IconThumbnailsRequest]) {
			expect(plugin.messages).toContain(request);
			request.permission(user, message);
			expect(checkPermission.mock.calls).toEqual(permissions);
			checkPermission.mockClear();
		}
		PlanIconSyncRequest.permission(user, message);
		expect(checkPermission.mock.calls).toEqual([
			["core.controller.update_config"], ["chat_relay.icons.manage"], ["core.mod_pack.list"],
		]);
		checkPermission.mockClear();
		PlanIconSyncRequest.permission(user, new MessageRequest(2, message.src, message.dst, "test", {instanceId: 1}));
		expect(checkPermission.mock.calls).toEqual([["core.controller.update_config"], ["chat_relay.icons.manage"]]);
	});

	it("only accepts one source on the wire", () => {
		const source = {packId: 77};
		const report = new PackIconDoctorRequest(77);
		expect(PackIconDoctorRequest.fromJSON(source)).toEqual(report);
		expect(matches(PackIconDoctorRequest.jsonSchema, {...source, instanceId: 1})).toBe(false);
		const review = new PlanIconSyncRequest(source, [plate]);
		const query = new IconThumbnailsRequest(source, `graphics:${"a".repeat(64)}`, [plate]);
		for (const [message, request] of [[PlanIconSyncRequest, review], [IconThumbnailsRequest, query]] as const) {
			expect(matches(message.jsonSchema, request)).toBe(true);
			expect(message.fromJSON(JSON.parse(JSON.stringify(request)))).toEqual(request);
			expect(matches(message.jsonSchema, {...request, instanceId: 1})).toBe(false);
			expect(matches(message.jsonSchema, {...request, packId: undefined})).toBe(false);
			expect(matches(message.jsonSchema, {...request, directory: "other"})).toBe(false);
		}
	});

	it("rejects quality selections before reading or writing for either sync source", async () => {
		const {engine, create, list} = setup();
		const revision = `graphics:${"a".repeat(64)}`;
		const refs: IconRef[] = [
			{category: "quality", id: "legendary"}, {...planet, quality: "rare"},
			{...unit, quality: "normal"}, {...unit, quality: "legendary"}, {...unit, quality: "missing"},
		];
		for (const source of [1, {packId: pack.id}]) {
			for (const ref of refs) {
				const selection = [plate, ref];
				expect(matches(PlanIconSyncRequest.jsonSchema, new PlanIconSyncRequest(source, selection))).toBe(false);
				const query = new IconThumbnailsRequest(source, revision, selection);
				expect(matches(IconThumbnailsRequest.jsonSchema, query)).toBe(false);
				expect(() => engine.plan(admin, source, selection)).toThrow("Invalid icon reference");
				await expect(engine.thumbnails(source, selection, revision)).rejects.toThrow("Invalid icon reference");
			}
		}
		expect(list).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
	});

	it.each(["space-location", "planet"])("reuses duplicate %s images across categories", async key => {
		const {engine, restart, create} = setup();
		catalog.publish(replay([...catalogIcons, tile("space-location", plate.id, "shared", key)]));
		const location: IconRef = {category: "space-location", id: plate.id};
		const plan = await engine.plan(admin, 1, [plate, unit, location, planet, planet]);
		expect(plan.rows.map(row => row.action)).toEqual(["create", "create", "reuse", "create"]);
		expect(create).not.toHaveBeenCalled();
		await engine.apply(admin, plan.id);
		const next = restart();
		const report = await next.doctor(1);
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
		expect(report.counts?.unchanged).toBe(4);
		expect(next.lookup(1, location)).toEqual(next.lookup(1, unit));
		expect(next.lookup(1, location)).not.toEqual(next.lookup(1, plate));
		expect(next.lookup(1, planet)).toBeDefined();
		expect(next.lookup(2, location)).toBeUndefined();
		expect(create).toHaveBeenCalledTimes(3);
	});

	it("reviews a full pack by item, charges only distinct new images and preserves the pilot", async () => {
		const {engine, create, restart} = setup();
		const aliases = Array.from({length: 398}, (_, i) => (
			tile("item", `variant-${i}`, i % 2 ? "shared" : "iron-plate")
		));
		const base = catalogIcons.filter(icon => icon.category !== "item" || icon.name !== "copy");
		catalog.publish(replay([...base, ...aliases]));
		await engine.apply(admin, (await engine.plan(admin, 1, [plate])).id);
		const before = await engine.doctor(1);
		const refs = before.rows.filter(r => r.category === "item" && r.state === "new")
			.map(({category, id}) => ({category, id}));
		const review = await engine.plan(admin, 1, refs);
		expect(review.rows).toHaveLength(399);
		expect(review.creates).toBe(1);
		expect(review.rows.filter(row => row.action === "reuse")).toHaveLength(398);
		expect(create).toHaveBeenCalledOnce();
		await engine.apply(admin, review.id);
		const next = restart();
		const after = await next.doctor(1);
		expect(after.counts).toMatchObject({unchanged: 400, new: 2});
		expect(next.lookup(1, plate)).toEqual(engine.lookup(1, plate));
		expect(next.lookup(1, planet)).toBeUndefined();
		expect((await next.plan(admin, 1, refs)).creates).toBe(0);
		expect(create).toHaveBeenCalledTimes(2);
	});

	it("reports one inventory per pass and counts unique pixels separately from mappings", async () => {
		const {engine, list, create} = setup();
		const [first, second] = await engine.scan([1, 1, 2]);
		expect(list).toHaveBeenCalledOnce();
		expect(first).toMatchObject({
			packId: 77, usable: 5, unique: 3, creates: 3, pending: 0, exitCode: 0, remaining: 2000,
			counts: {new: 5, unchanged: 0},
		});
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(first)))).toBe(true);
		expect(second.packId).toBe(88);
		expect(await readdir(directory)).toHaveLength(0);
		expect(create).not.toHaveBeenCalled();
		await engine.apply(admin, (await engine.plan(admin, 1, pilot)).id);
		expect(await engine.doctor(1)).toMatchObject({remaining: 1997, counts: {unchanged: 3, new: 2}, creates: 0});
		expect(await engine.doctor(2)).toMatchObject({counts: {unchanged: 0, new: 5}, creates: 0});
	});

	it("identifies remote deletions, manual edits and unresolved creates without writing", async () => {
		const {engine, inventory, create} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, [plate, unit])).id);
		create.mockRejectedValueOnce(new Error("interrupted"));
		await expect(engine.apply(admin, (await engine.plan(admin, 1, [planet])).id)).rejects.toThrow();
		inventory.pop();
		inventory[0].name = "manual";
		const write = vi.spyOn(IconRegistry.prototype, "write");
		const report = await engine.doctor(1);
		expect(report).toMatchObject({pending: 1, counts: {missing: 2}, creates: 2, exitCode: 1});
		expect(report.rows[0]).toMatchObject({conflict: true, state: "missing"});
		expect(write).not.toHaveBeenCalled();
		expect(create).toHaveBeenCalledTimes(3);
	});

	it("separates unknown coverage from zero slots and never leaks upstream errors", async () => {
		const {engine, inventory, state, list} = setup();
		inventory.push(...Array.from({length: 2000}, (_, i) => ({name: "manual", id: String(i)})));
		expect(await engine.doctor(1)).toMatchObject({exitCode: 1, remaining: 0});
		list.mockRejectedValueOnce(new Error("private data"));
		const denied = await engine.doctor(1);
		expect(denied).toMatchObject({exitCode: 2, remaining: null, counts: null, usable: 5});
		expect(formatDoctor(denied)).toMatch(/Free slots unknown/);
		expect(JSON.stringify(denied)).not.toContain("private data");
		catalog.publish();
		expect(await engine.doctor(1)).toMatchObject({exitCode: 2, usable: null, counts: null, remaining: 0});
		Object.assign(state, {session: undefined});
		expect(await engine.doctor(1)).toMatchObject({applicationId: null, pending: null, exitCode: 2});
	});

	it("runs the registered CLI and returns JSON and the diagnostic exit code", async () => {
		const {engine, list} = setup();
		const root = new CommandTree({name: "root", description: ""});
		const attach = vi.fn();
		await register(ctlContext({plugin: {name: "chat_relay"}, hooks: {addCommands: {attach}}}));
		await attach.mock.calls[0][1](root);
		const original = process.exitCode;
		const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			list.mockRejectedValueOnce(new Error("offline"));
			await runCommand(root, "chat-relay icons doctor", {instance: 1, json: true}, {
				send: async req => engine.doctor((req as IconDoctorRequest).instanceId),
				output: {result: (_data, print) => print!()},
			});
			expect(process.exitCode).toBe(2);
			expect(JSON.parse(String(output.mock.calls[0][0]))).toMatchObject({exitCode: 2, packId: 77});
		} finally {
			process.exitCode = original;
			output.mockRestore();
		}
	});
});
