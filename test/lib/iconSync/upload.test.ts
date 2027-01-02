import {readdir} from "node:fs/promises";
import {Check as matches} from "@sinclair/typebox/value";
import {PNG} from "pngjs";
import {describe, expect, it, vi} from "vitest";
import {EmojiRateLimit} from "../../../discord/index.js";
import {IconJobRequest, RemoveEmojiRequest} from "../../../index.js";
import {IconJobs} from "../../../lib/iconJobs.js";
import {IconRegistry} from "../../../lib/iconRegistry.js";
import {IconReportSchema} from "../../../lib/iconReport.js";
import {skipWaits} from "../skipWaits.js";
import {admin, app, directory, pilot, planet, plate, setup, temporaryCatalog, unit} from "./setup.js";

temporaryCatalog();

describe("Uploading the emojis of a review", () => {
	it("sends each icon to the app as a tile of 128 pixels under its readable name", async () => {
		const {engine, create} = setup();
		await engine.apply(admin, (await engine.plan(admin, 1, pilot)).id);
		const sent = create.mock.calls.map(([name, png]) => {
			const {width, height} = PNG.sync.read(png);
			return [name, width, height];
		});
		expect(sent).toEqual([["iron_plate", 128, 128], ["processing_unit", 128, 128], ["nauvis", 128, 128]]);
	});

	it("rejects reassignment to identical artwork while rechecking inventory for an upload", async () => {
		const {engine, list, state, create, registry} = setup();
		const plan = await engine.plan(admin, 1, [plate]);
		list.mockImplementationOnce(async () => {
			state.pack = {...state.pack, id: 88};
			return [];
		});
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Bot or export changed");
		expect(create).not.toHaveBeenCalled();
		expect((await registry.read()).bindings).toEqual([]);
	});

	it("tracks a sync by pack through completion and binds only that pack without any instance lookup", async () => {
		const {engine, instancePack, create, registry} = setup();
		instancePack.mockImplementation(() => { throw new Error("No instances"); });
		const source = {packId: 77};
		const report = await engine.doctor(source);
		expect(report).toMatchObject({packId: 77, usable: 5});
		expect(report).not.toHaveProperty("instanceId");
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
		const plan = await engine.plan(admin, source, [plate]);
		expect(plan).toMatchObject({packId: 77, revision: report.revision, creates: 1});
		expect(create).not.toHaveBeenCalled();
		const jobs = new IconJobs(engine, vi.fn());
		const job = jobs.start(admin, plan.id);
		expect(job).toMatchObject({packId: 77, state: "running"});
		expect(job).not.toHaveProperty("instanceId");
		expect(matches(IconJobRequest.Response.jsonSchema, {job})).toBe(true);
		await vi.waitFor(() => expect(jobs.status(admin)).toMatchObject({packId: 77, state: "complete", created: 1}));
		expect((await registry.read()).bindings).toEqual([expect.objectContaining({packId: 77})]);
		expect((await engine.doctor(source)).counts?.unchanged).toBe(1);
		expect((await engine.doctor({packId: 88})).counts?.unchanged).toBe(0);
		expect(instancePack).not.toHaveBeenCalled();
	});

	it("does not substitute another export for a missing, deleted or revoked pack", async () => {
		const {engine, create, instancePack, packs, state} = setup();
		const target = {packId: 77};
		await expect(engine.plan("other", target, [plate])).rejects.toThrow("denied");
		const review = await engine.plan(admin, target, [plate]);
		state.pack.isDeleted = true;
		await expect(engine.apply(admin, review.id)).rejects.toThrow("Missing icon export");
		packs.delete(77);
		await expect(engine.plan(admin, target, [plate])).rejects.toThrow("Missing icon export");
		expect((await engine.doctor(target)).steps.join(" ")).not.toMatch(/instance/i);
		expect(instancePack).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
	});

	it("isolates progress, stops between creates and reuses the completed upload after restart", async () => {
		const {engine, create, restart} = setup();
		const finished = vi.fn();
		const jobs = new IconJobs(engine, finished);
		const {id} = await engine.plan(admin, 1, [plate, unit]);
		const real = create.getMockImplementation()!;
		create.mockImplementationOnce(async (name, png) => {
			expect(jobs.status("other", id)).toBeUndefined();
			expect(jobs.status(admin, "another")).toMatchObject({state: "running"});
			expect(jobs.status(admin, id)).toMatchObject({state: "stopping"});
			return real(name, png);
		});
		const running = jobs.start(admin, id);
		expect(running).toMatchObject({state: "running", total: 2, created: 0});
		expect(jobs.start(admin, id)).toEqual(running);
		await vi.waitFor(() => expect(finished).toHaveBeenCalledOnce());
		expect(jobs.status(admin)).toMatchObject({state: "cancelled", created: 1});
		expect(create).toHaveBeenCalledOnce();
		const next = restart();
		const retry = await next.plan(admin, 1, [plate, unit]);
		expect(retry.creates).toBe(1);
		const resumed = new IconJobs(next, finished);
		resumed.start(admin, retry.id);
		await vi.waitFor(() => expect(resumed.status(admin)?.state).toBe("complete"));
		expect(create).toHaveBeenCalledTimes(2);
		const report = await next.doctor(1);
		expect(report.rows[0].emojiId).toBe(next.lookup(1, plate)?.id);
		expect(report.rows[2].emojiId).toBeUndefined();
	});

	it("previews without writes, commits exactly the selection, then survives a restart and no-op replay", async () => {
		const {engine, create, restart, registry, list} = setup();
		const selection = [...pilot, plate];
		const plan = await engine.plan(admin, 1, selection);
		expect(plan).toMatchObject({applicationId: app, packId: 77, creates: 3, remaining: 2000});
		expect(plan.rows.map(row => row.action)).toEqual(["create", "create", "create"]);
		expect(create).not.toHaveBeenCalled();
		expect(await readdir(directory)).toHaveLength(0);
		selection[0] = {category: "item", id: "other"};
		await expect(engine.apply(admin, plan.id)).resolves.toMatchObject({created: 3});
		expect(create).toHaveBeenCalledTimes(3);
		const saved = await registry.read();
		expect(saved.bindings).toHaveLength(3);
		expect(JSON.stringify(saved)).not.toMatch(/base64|iVBOR|token|operator/);
		const next = restart();
		expect(next.lookup(1, plate)).toBeUndefined();
		await next.scan([1]);
		const reads = list.mock.calls.length;
		expect(next.lookup(1, plate)?.id).toBe(saved.icons[0].emojiId);
		expect(next.lookup(1, planet)?.id).toBe(saved.icons[2].emojiId);
		expect(list).toHaveBeenCalledTimes(reads);
		const again = await next.plan(admin, 1, pilot);
		expect(again.creates).toBe(0);
		const write = vi.spyOn(IconRegistry.prototype, "write");
		expect((await next.apply(admin, again.id)).created).toBe(0);
		expect(write).not.toHaveBeenCalled();
		expect(create).toHaveBeenCalledTimes(3);
	});

	it("identifies the same Discord slot across packs and protects it from external deletion", async () => {
		const {engine, inventory, state} = setup();
		const remove = vi.fn();
		state.session = {...state.session, remove, rename: vi.fn()};
		for (const packId of [77, 88]) {
			await engine.apply(admin, (await engine.plan(admin, {packId}, [plate])).id);
		}
		const [emoji] = inventory;
		await expect(engine.remove(vi.fn(), new RemoveEmojiRequest(app, emoji.id, emoji.name))).rejects.toThrow();
		expect(inventory).toHaveLength(1);
		expect(engine.lookup(1, plate)).toEqual(engine.lookup(2, plate));
		expect((await engine.doctor({packId: 77})).rows).toContainEqual(expect.objectContaining({
			id: plate.id, state: "unchanged", emojiName: emoji.name, emojiId: emoji.id,
		}));
		expect(remove).not.toHaveBeenCalled();
	});

	it("recreates a missing upload under the same name when that name is free", async () => {
		const {engine, inventory} = setup();
		async function addPlate() {
			const plan = await engine.plan(admin, 1, [plate]);
			await engine.apply(admin, plan.id);
			return inventory.at(-1)?.name;
		}
		expect(await addPlate()).toBe("iron_plate");
		inventory.length = 0;
		expect(await addPlate()).toBe("iron_plate");
		inventory[0] = {id: "111111111111111111", name: "IRON_PLATE"};
		expect(await addPlate()).toBe("iron_plate_2");
	});

	it("persists intent before a lost response and never adopts a remote emoji by name", async () => {
		const {engine, create, inventory, restart, registry} = setup();
		create.mockImplementationOnce(async name => {
			expect((await registry.read()).icons[0].emojiId).toBeNull();
			inventory.push({name, id: "111111111111111111"});
			throw new Error("Timeout");
		});
		const plan = await engine.plan(admin, 1, [plate]);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Timeout");
		const next = restart();
		const review = await next.plan(admin, 1, [plate]);
		expect(review.rows[0].action).toBe("conflict");
		await next.apply(admin, review.id);
		expect(create).toHaveBeenCalledOnce();
		expect(next.lookup(1, plate)).toBeUndefined();
	});

	it("only retries an unconfirmed missing create after a fresh review", async () => {
		const {engine, create, restart} = setup();
		create.mockRejectedValueOnce(new Error("Unavailable"));
		const plan = await engine.plan(admin, 1, [plate]);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Unavailable");
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Unknown");
		const next = restart();
		const retry = await next.plan(admin, 1, [plate]);
		expect(retry.rows[0].action).toBe("retry");
		expect(create).toHaveBeenCalledOnce();
		await next.apply(admin, retry.id);
		expect(next.lookup(1, plate)).toBeDefined();
	});

	it("stops between uploads and reuses confirmed results on resume", async () => {
		const {engine, create, restart, registry} = setup();
		const stop = new AbortController();
		const first = create.getMockImplementation()!;
		create.mockImplementationOnce(async (name, png) => {
			const result = await first(name, png);
			stop.abort();
			return result;
		});
		const plan = await engine.plan(admin, 1, pilot);
		await expect(engine.apply(admin, plan.id, stop.signal)).rejects.toThrow();
		expect((await registry.read()).icons[0].emojiId).toBeTruthy();
		const next = restart();
		const review = await next.plan(admin, 1, pilot);
		expect(review.creates).toBe(2);
		await next.apply(admin, review.id);
		expect(create).toHaveBeenCalledTimes(3);
	});

	it.each(["permission", "rotation", "export", "inventory", "expiry"])("rejects changes to %s", async change => {
		const {engine, inventory, state, create} = setup();
		const plan = await engine.plan(admin, 1, pilot);
		if (change === "permission") { state.allowed = false; }
		if (change === "rotation") { state.session = {...state.session, generation: Symbol("new")}; }
		if (change === "export") { state.pack.id += 1; }
		if (change === "inventory") { inventory.push({id: app, name: "manual"}); }
		if (change === "expiry") { vi.spyOn(Date, "now").mockReturnValue(plan.expires); }
		await expect(engine.apply(admin, plan.id)).rejects.toThrow();
		expect(create).not.toHaveBeenCalled();
	});

	it("checks authorization before inventory access and consumes a review only once", async () => {
		const {engine, list, create} = setup();
		await expect(engine.plan("other", 1, pilot)).rejects.toThrow("denied");
		expect(list).not.toHaveBeenCalled();
		const plan = await engine.plan(admin, 1, [plate]);
		await expect(engine.apply("other", plan.id)).rejects.toThrow("Unknown");
		const runs = await Promise.allSettled([engine.apply(admin, plan.id), engine.apply(admin, plan.id)]);
		expect(runs.map(run => run.status)).toEqual(["fulfilled", "rejected"]);
		expect(create).toHaveBeenCalledOnce();
	});

	it("detects insufficient capacity before the first write", async () => {
		const {engine, inventory, create} = setup();
		for (let i = 0; i < 1999; i++) { inventory.push({id: String(100000000000000000n + BigInt(i)), name: `x${i}`}); }
		const plan = await engine.plan(admin, 1, pilot);
		expect(plan.remaining).toBe(1);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("capacity");
		expect(create).not.toHaveBeenCalled();
	});

	it("bounds retries to explicit rate limits", async () => {
		const waited = skipWaits();
		const {engine, create} = setup();
		create.mockRejectedValue(new EmojiRateLimit(1000));
		const plan = await engine.plan(admin, 1, [unit]);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("rate limit");
		expect(waited()).toBe(2000);
		expect(create).toHaveBeenCalledTimes(3);
	});

	it("rechecks permissions before a rate-limited retry", async () => {
		skipWaits();
		const {engine, create, state} = setup();
		create.mockImplementationOnce(async () => {
			state.allowed = false;
			throw new EmojiRateLimit(1000);
		});
		const plan = await engine.plan(admin, 1, [unit]);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("denied");
		expect(create).toHaveBeenCalledOnce();
	});

	it("does not start a create when recording its intent fails", async () => {
		const {engine, create} = setup();
		const plan = await engine.plan(admin, 1, [planet]);
		vi.spyOn(IconRegistry.prototype, "write").mockRejectedValueOnce(new Error("disk full"));
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("disk full");
		expect(create).not.toHaveBeenCalled();
	});
});
