import {readdir} from "node:fs/promises";
import {Check as matches} from "@sinclair/typebox/value";
import {PNG} from "pngjs";
import {describe, expect, it, vi} from "vitest";
import {EmojiRateLimit} from "../../../discord/index.js";
import {IconJobs} from "../../../lib/iconJobs.js";
import {IconRegistry} from "../../../lib/iconRegistry.js";
import {IconReportSchema} from "../../../lib/iconReport.js";
import {skipWaits} from "../skipWaits.js";
import {
	admin, app, directory, elsewhere, pilot, planet, plate, serverId, target, temporaryCatalog, unit, variant,
	withServer,
} from "./setup.js";

temporaryCatalog();

describe("Server emoji synchronization", () => {
	it.each([undefined, serverId])("creates readable names, preserving IDs and avoiding collisions on %s", async id => {
		const {engine, restart, inventory, server} = withServer();
		const remote = id ? server.emojis : inventory;
		remote.push({name: "IRON_PLATE", id: "800000000000000001"});
		const plan = await engine.plan(admin, target, [plate, unit], id);
		await engine.apply(admin, plan.id);
		expect(remote.map(e => e.name)).toEqual(["IRON_PLATE", "iron_plate_2", "processing_unit"]);
		const next = restart();
		await next.scan([1], id);
		expect(next.lookup(1, plate, id)).toEqual(remote[1]);
		expect(next.lookup(1, unit, id)).toEqual(remote[2]);
		expect((await next.plan(admin, target, [plate, unit], id)).creates).toBe(0);
	});

	it.each([undefined, serverId])("reports the verified Discord name for bound aliases on %s", async id => {
		const {engine, restart, inventory, server} = withServer();
		const alias = {...planet, id: "copy"};
		const plan = await engine.plan(admin, target, [alias, plate], id);
		expect(plan.creates).toBe(1);
		await engine.apply(admin, plan.id);
		const [emoji] = id ? server.emojis : inventory;
		const next = restart();
		const report = await next.doctor(target, id);
		const bound = report.rows.filter(row => row.state === "unchanged");
		expect(bound.map(row => row.emojiId)).toEqual([emoji.id, emoji.id]);
		expect(next.lookup(1, alias, id)).toEqual(next.lookup(1, plate, id));
		expect(bound.map(row => row.emojiName)).toEqual([emoji.name, emoji.name]);
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
		const rowSchema = IconReportSchema.properties.rows.items;
		expect(matches(rowSchema, {...bound[0], emojiName: undefined})).toBe(true);
		expect(matches(rowSchema, {...bound[0], emojiName: "<:unsafe:123>"})).toBe(false);
		// The item named "copy" shares these pixels but was never bound.
		const unbound = report.rows.find(row => row.category === "item" && row.id === "copy")!;
		expect(unbound.state).toBe("new");
		expect(unbound.emojiName).toBeUndefined();
		emoji.name = "renamed_by_owner";
		const stale = await next.doctor(target, id);
		expect(stale.counts?.missing).toBe(2);
		expect(stale.rows.every(row => !row.emojiId && !row.emojiName)).toBe(true);
	});

	it("reviews export pixels directly, deduplicates and restores the server journal independently", async () => {
		const {engine, create, list, server, upload, restart, registry, instancePack, mayManage} = withServer();
		const report = await engine.doctor(target, serverId);
		expect(report).toMatchObject({server: {id: serverId, name: "Factory", capacity: 50, canCreate: true},
			remaining: 2, used: 48, counts: {new: 5}});
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
		const refs = [plate, {...plate, id: "copy"}, unit];
		const plan = await engine.plan(admin, target, refs, serverId);
		expect(plan).toMatchObject({serverId, serverName: "Factory", creates: 2, remaining: 2});
		expect(plan.rows.map(r => r.action)).toEqual(["create", "reuse", "create"]);
		expect(mayManage).toHaveBeenCalledWith(admin, target, serverId);
		expect(upload).not.toHaveBeenCalled();
		expect(await readdir(directory)).toHaveLength(0);
		const jobs = new IconJobs(engine, vi.fn());
		const job = jobs.start(admin, plan.id);
		expect(job).toMatchObject({serverId, serverName: "Factory", total: 2});
		await vi.waitFor(() => expect(jobs.status(admin)).toMatchObject({state: "complete", created: 2}));
		expect(instancePack).not.toHaveBeenCalled();
		expect(server.emojis[0].name).toContain("iron_plate");
		expect(server.emojis[1].name).toContain("processing_unit");
		expect(list).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
		expect((await registry.read()).bindings).toEqual([]);
		expect(engine.lookup(1, plate, serverId)).toEqual(server.emojis[0]);
		expect(engine.lookup(1, variant, serverId)).toEqual(server.emojis[1]);
		expect(engine.lookup(1, variant)).toBeUndefined();
		expect(engine.lookup(1, plate, elsewhere)).toBeUndefined();
		const next = restart();
		expect(await next.registeredServers()).toEqual([serverId]);
		expect((await next.scan([1, 2], serverId))[0]).toMatchObject({counts: {unchanged: 3}, remaining: 0});
		expect(next.lookup(1, plate, serverId)).toEqual(server.emojis[0]);
		expect(next.lookup(2, plate, serverId)).toBeUndefined();
		const again = await next.plan(admin, target, refs, serverId);
		expect(again.creates).toBe(0);
		await next.apply(admin, again.id);
		expect(upload).toHaveBeenCalledTimes(2);
	});

	it("prefers the server in its own guild, falling back to the independently verified app", async () => {
		const {engine, server, inventory, listServer, state} = withServer();
		await engine.apply(admin, (await engine.plan(admin, target, [plate])).id);
		await engine.apply(admin, (await engine.plan(admin, target, [plate], serverId)).id);
		expect(engine.lookup(1, plate, serverId)).toEqual(server.emojis[0]);
		expect(engine.lookup(1, plate, elsewhere)).toEqual(inventory[0]);
		await engine.scan([1]);
		expect(engine.lookup(1, plate, serverId)).toEqual(server.emojis[0]);
		server.emojis[0].usable = false;
		const report = await engine.doctor(target, serverId);
		expect(report.rows[0]).toMatchObject({conflict: true, state: "missing"});
		expect(engine.lookup(1, plate, serverId)).toEqual(inventory[0]);
		server.emojis[0].usable = true;
		await engine.scan([1], serverId);
		expect(engine.lookup(1, plate, serverId)?.id).toEqual(server.emojis[0].id);
		listServer.mockRejectedValueOnce(new Error("private"));
		const failure = await engine.doctor(target, serverId);
		expect(failure).toMatchObject({counts: null, remaining: null, exitCode: 2});
		expect(JSON.stringify(failure)).not.toContain("private");
		expect(engine.lookup(1, plate, serverId)).toEqual(inventory[0]);
		state.session = {...state.session, generation: Symbol("replacement")};
		expect(engine.lookup(1, plate, serverId)).toBeUndefined();
	});

	it("does not adopt a server emoji by name after an uncertain result, including from another alias", async () => {
		const {engine, upload, restart, server} = withServer();
		const create = upload.getMockImplementation()!;
		upload.mockImplementationOnce(async (...args) => {
			await create(...args);
			throw new Error("lost response");
		});
		const plan = await engine.plan(admin, target, [plate], serverId);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("lost response");
		const next = restart();
		const review = await next.plan(admin, target, [{...plate, id: "copy"}], serverId);
		expect(review.rows[0].action).toBe("conflict");
		expect(next.lookup(1, plate, serverId)).toBeUndefined();
		server.emojis[0].name = server.emojis[0].name.toUpperCase();
		server.emojis[0].usable = false;
		const reserved = await next.plan(admin, target, [plate], serverId);
		expect(reserved.rows[0].action).toBe("conflict");
		await expect(next.apply(admin, reserved.id)).rejects.toThrow("Blocked");
		expect(upload).toHaveBeenCalledOnce();
	});

	it("drops stale server lookups when inventory fails during review and keeps the app fallback", async () => {
		const {engine, inventory, listServer} = withServer();
		await engine.apply(admin, (await engine.plan(admin, target, [plate])).id);
		await engine.apply(admin, (await engine.plan(admin, target, [plate], serverId)).id);
		listServer.mockRejectedValueOnce(new Error("offline"));
		await expect(engine.plan(admin, target, [plate], serverId)).rejects.toThrow();
		expect(engine.lookup(1, plate, serverId)).toEqual(inventory[0]);
	});

	it("does not scan a previous bot's server through a new authenticated session", async () => {
		const {engine, state, listServer} = withServer();
		const scan = engine.scan([1], serverId);
		state.session = {...state.session, generation: Symbol("new bot")};
		await expect(scan).rejects.toThrow("Bot changed");
		expect(listServer).not.toHaveBeenCalled();
	});

	it("stops between uploads if a server changes and reuses confirmed creates on the next review", async () => {
		const {engine, server, upload} = withServer();
		const plan = await engine.plan(admin, target, [plate, unit], serverId);
		const send = upload.getMockImplementation()!;
		upload.mockImplementationOnce(async (...args) => {
			server.name = "New name";
			return send(...args);
		});
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Server inventory changed");
		expect(upload).toHaveBeenCalledOnce();
		const retry = await engine.plan(admin, target, [plate, unit], serverId);
		expect(retry).toMatchObject({serverName: "New name", creates: 1, remaining: 1});
		await engine.apply(admin, retry.id);
		expect(upload).toHaveBeenCalledTimes(2);
	});

	it.each(["id", "app", "rename", "access", "permission", "capacity", "inventory", "bot"])(
		"refuses server review after a change to %s", async change => {
			const {engine, state, server, upload, create} = withServer();
			const plan = await engine.plan(admin, target, [plate], serverId);
			if (change === "id") { server.id = elsewhere; }
			if (change === "app") { server.applicationId = elsewhere; }
			if (change === "rename") { server.name = "Different"; }
			if (change === "access") { server.canCreate = false; }
			if (change === "permission") { state.allowed = false; }
			if (change === "capacity") { server.capacity += 1; }
			if (change === "inventory") { server.emojis.push({name: "manual", id: elsewhere}); }
			if (change === "bot") { state.session = {...state.session, generation: Symbol("new bot")}; }
			await expect(engine.apply(admin, plan.id)).rejects.toThrow();
			expect(upload).not.toHaveBeenCalled();
			expect(create).not.toHaveBeenCalled();
			expect(await readdir(directory)).toHaveLength(0);
		},
	);

	it("keeps inspection read-only without create access and refuses an oversized job before writing", async () => {
		const {engine, server, upload} = withServer();
		server.canCreate = false;
		expect((await engine.doctor(target, serverId)).server?.canCreate).toBe(false);
		await expect(engine.plan(admin, target, [plate], serverId)).rejects.toThrow();
		server.canCreate = true;
		const plan = await engine.plan(admin, target, pilot, serverId);
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("capacity");
		expect(upload).not.toHaveBeenCalled();
		expect(await readdir(directory)).toHaveLength(0);
	});

	it("retries a limited second preflight without replaying the first upload or leaving pending entries", async () => {
		const waited = skipWaits();
		const {engine, upload, listServer} = withServer();
		const plan = await engine.plan(admin, target, [plate, unit], serverId);
		const send = upload.getMockImplementation()!;
		upload.mockImplementationOnce(async (...args) => {
			const emoji = await send(...args);
			listServer.mockRejectedValueOnce(new EmojiRateLimit(2000));
			return emoji;
		});
		await expect(engine.apply(admin, plan.id)).resolves.toMatchObject({created: 2});
		expect(waited()).toBe(2000);
		expect(upload).toHaveBeenCalledTimes(2);
		const data = await new IconRegistry(directory, app, serverId).read();
		expect(data.bindings).toHaveLength(2);
		expect(data.icons.every(entry => entry.emojiId)).toBe(true);
	});

	it("recovers from rate limits on dashboard, review and apply inventory reads", async () => {
		const waited = skipWaits();
		const {engine, listServer, upload} = withServer();
		listServer.mockRejectedValueOnce(new EmojiRateLimit(1000));
		expect((await engine.doctor(target, serverId)).server?.id).toBe(serverId);
		listServer.mockRejectedValueOnce(new EmojiRateLimit(1000));
		const plan = await engine.plan(admin, target, [plate], serverId);
		expect(upload).not.toHaveBeenCalled();
		listServer.mockRejectedValueOnce(new EmojiRateLimit(1000));
		await engine.apply(admin, plan.id);
		expect(upload).toHaveBeenCalledOnce();
		expect(waited()).toBe(3000);
	});

	it("sends each icon to the chosen server as a tile of 128 pixels under its readable name", async () => {
		const {engine, listServer, upload} = withServer();
		await engine.apply(admin, (await engine.plan(admin, target, [plate, unit], serverId)).id);
		const sent = upload.mock.calls.map(([id, name, png]) => {
			const {width, height} = PNG.sync.read(png);
			return [id, name, width, height];
		});
		expect(sent).toEqual([[serverId, "iron_plate", 128, 128], [serverId, "processing_unit", 128, 128]]);
		expect(new Set(listServer.mock.calls.flat())).toEqual(new Set([serverId]));
	});

	it("stops an apply inventory retry immediately when cancelled", async () => {
		const waited = skipWaits();
		const {engine, listServer, upload} = withServer();
		const plan = await engine.plan(admin, target, [plate], serverId);
		const controller = new AbortController();
		listServer.mockClear().mockImplementationOnce(async () => {
			setTimeout(() => controller.abort(), 1000);
			throw new EmojiRateLimit(30_000);
		});
		await expect(engine.apply(admin, plan.id, controller.signal)).rejects.toMatchObject({name: "AbortError"});
		expect(waited()).toBe(1000);
		expect(listServer).toHaveBeenCalledOnce();
		expect(upload).not.toHaveBeenCalled();
	});

	it("honors lost permissions when retrying a server preflight", async () => {
		skipWaits();
		const {engine, listServer, server, upload} = withServer();
		const plan = await engine.plan(admin, target, [plate], serverId);
		listServer.mockImplementationOnce(listServer.getMockImplementation()!).mockImplementationOnce(async () => {
			server.canCreate = false;
			throw new EmojiRateLimit(1000);
		});
		await expect(engine.apply(admin, plan.id)).rejects.toThrow("Server inventory changed");
		expect(upload).not.toHaveBeenCalled();
	});

	it("shares one bounded retry budget across preflight and create", async () => {
		const waited = skipWaits();
		const {engine, listServer, upload} = withServer();
		const plan = await engine.plan(admin, target, [plate], serverId);
		listServer.mockImplementationOnce(listServer.getMockImplementation()!)
			.mockRejectedValueOnce(new EmojiRateLimit(1000));
		upload.mockRejectedValue(new EmojiRateLimit(1000));
		await expect(engine.apply(admin, plan.id)).rejects.toBeInstanceOf(EmojiRateLimit);
		expect(waited()).toBe(2000);
		expect(upload).toHaveBeenCalledTimes(2);
	});

	it("revalidates Discord permissions after rate limiting before retrying a create", async () => {
		skipWaits();
		const {engine, upload, server} = withServer();
		const plan = await engine.plan(admin, target, [plate], serverId);
		upload.mockImplementationOnce(async () => {
			server.canCreate = false;
			throw new EmojiRateLimit(1000);
		});
		await expect(engine.apply(admin, plan.id)).rejects.toThrow();
		expect(upload).toHaveBeenCalledOnce();
	});
});
