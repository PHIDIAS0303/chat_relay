import {Check as matches} from "@sinclair/typebox/value";
import {describe, expect, it, vi} from "vitest";
import {commands as relayCommands} from "../../../ctl.js";
import {AppEmojiNamesRequest} from "../../../index.js";
import {prototypeName} from "../../../lib/iconDiff.js";
import {emojiName} from "../../../lib/iconTiles.js";
import {runCommand} from "../../fakes.js";
import {admin, app, elsewhere, pack, planet, plate, serverId, setup, target, temporaryCatalog} from "./setup.js";

temporaryCatalog();

async function legacyApp() {
	const ctx = setup();
	const plan = await ctx.engine.plan(admin, target, [plate, {...plate, id: "copy"}, planet]);
	await ctx.engine.apply(admin, plan.id);
	const data = await ctx.registry.read();
	for (const icon of data.icons) {
		delete icon.name;
		ctx.inventory.find(e => e.id === icon.emojiId)!.name = emojiName(icon.digest);
	}
	await ctx.registry.write(data);
	const rename = vi.fn(async (id: string, name: string) => {
		const entry = ctx.inventory.find(e => e.id === id)!;
		entry.name = name;
		return {...entry};
	});
	ctx.state.session.rename = rename;
	const check = vi.fn();
	const engine = ctx.restart();
	return {...ctx, engine, rename, check, data};
}

describe("readable application emoji migration", () => {
	const preview = () => new AppEmojiNamesRequest(app, pack.id, false);
	it("uses Discord-safe prototype names and keeps suffixes inside the length limit", () => {
		const name = (id: string, ...taken: string[]) => prototypeName({...plate, id}, new Set(taken));
		expect(name("iron-ore")).toBe("iron_ore");
		expect(name("Iron.Ore", "iron_ore", "iron_ore_2")).toBe("iron_ore_3");
		expect(name("x")).toBe("item_x");
		expect(name("鉄")).toBe("item_icon");
		const full = "a".repeat(32);
		expect(name(`${full}x`)).toBe(full);
		expect(name(`${full}x`, full)).toBe(`${"a".repeat(30)}_2`);
	});

	it("previews by default and only submits explicit batches for the requested application", async () => {
		const plan = Array.from({length: 9}, (_, i) => ({id: app + i, name: `item_${i}`, oldName: "old_name"}));
		const result = vi.fn();
		const send = vi.fn(async (req: object) => (req as AppEmojiNamesRequest).changes ?? plan);
		const names = (args: object) => runCommand(relayCommands, "icons names", {...args}, {send, output: {result}});
		const options = {application: app, pack: pack.id};
		await names(options);
		expect(send.mock.calls).toEqual([[preview()]]);
		expect(result).toHaveBeenCalledWith({...options, applied: false, restore: false, changes: plan});
		send.mockClear();
		await names({...options, apply: true, restore: true});
		const batches = [undefined, plan.slice(0, 8), plan.slice(8)];
		expect(send.mock.calls).toEqual(batches.map(rows => [new AppEmojiNamesRequest(app, pack.id, true, rows)]));
	});

	it("stops before the first write if Discord changes after planning", async () => {
		const {engine, registry, inventory, list, rename, check, data} = await legacyApp();
		const plan = await engine.names(check, preview());
		list.mockResolvedValueOnce(structuredClone(inventory))
			.mockResolvedValueOnce([...inventory, {id: elsewhere, name: "IRON_PLATE"}]);
		await expect(engine.names(check, new AppEmojiNamesRequest(app, pack.id, false, plan))).rejects.toThrow();
		expect(rename).not.toHaveBeenCalled();
		expect(await registry.read()).toEqual(data);
	});

	it("previews without writes, renames each verified image once and restores the same IDs", async () => {
		const {engine, registry, inventory, rename, check, data, restart} = await legacyApp();
		const before = structuredClone(inventory);
		const plan = await engine.names(check, preview());
		expect(plan.map(change => change.name)).toEqual(["iron_plate", "nauvis"]);
		expect(await registry.read()).toEqual(data);
		expect(rename).not.toHaveBeenCalled();
		const apply = new AppEmojiNamesRequest(app, pack.id, false, plan);
		expect(matches(AppEmojiNamesRequest.jsonSchema, apply)).toBe(true);
		expect(matches(AppEmojiNamesRequest.jsonSchema, {...apply, serverId})).toBe(false);
		expect(AppEmojiNamesRequest.fromJSON(JSON.parse(JSON.stringify(apply)))).toEqual(apply);
		await engine.names(check, apply);
		expect(rename).toHaveBeenCalledTimes(2);
		expect(inventory.map(e => e.id)).toEqual(before.map(e => e.id));
		expect(engine.lookup(1, {...plate, id: "copy"})).toEqual(inventory[0]);
		const next = restart();
		await next.scan([1]);
		expect(next.lookup(1, plate)?.name).toBe("iron_plate");
		expect(await next.names(check, preview())).toEqual([]);
		const undo = await next.names(check, new AppEmojiNamesRequest(app, pack.id, true));
		await next.names(check, new AppEmojiNamesRequest(app, pack.id, true, undo));
		expect(inventory).toEqual(before);
		expect(await registry.read()).toEqual(data);
	});

	it("excludes unverified and external records and rejects a changed plan, bot or permissions", async () => {
		const {engine, inventory, rename, check, state} = await legacyApp();
		inventory[0].name = "manual";
		inventory.push({id: elsewhere, name: "NAUVIS"});
		const plan = await engine.names(check, preview());
		expect(plan.map(e => e.name)).toEqual(["nauvis_2"]);
		const changed = new AppEmojiNamesRequest(app, pack.id, false, [{...plan[0], name: "other"}]);
		await expect(engine.names(check, changed)).rejects.toThrow();
		const apply = new AppEmojiNamesRequest(app, pack.id, false, plan);
		await expect(engine.names(() => { throw new Error("Denied"); }, apply)).rejects.toThrow();
		state.session = {...state.session, applicationId: elsewhere};
		await expect(engine.names(check, apply)).rejects.toThrow();
		expect(rename).not.toHaveBeenCalled();
	});

	it("recovers an ambiguous rename by ID on the next explicit apply without replay", async () => {
		const {engine, registry, inventory, rename, check, restart} = await legacyApp();
		const [change] = await engine.names(check, preview());
		rename.mockImplementationOnce(async (_id, name) => {
			expect((await registry.read()).icons[0].pendingName).toBe(name);
			inventory[0].name = name;
			throw new Error("timeout");
		});
		await expect(engine.names(check, new AppEmojiNamesRequest(app, pack.id, false, [change]))).rejects.toThrow();
		const next = restart();
		await next.scan([1]);
		expect(next.lookup(1, plate)).toEqual(inventory[0]);
		const plan = await next.names(check, preview());
		await next.names(check, new AppEmojiNamesRequest(app, pack.id, false, plan));
		expect(rename).toHaveBeenCalledTimes(2);
		expect((await registry.read()).icons[0].pendingName).toBeUndefined();
	});

	it.each([true, false])("keeps both names if a reversal fails after a lost reply (restore %s)", async restore => {
		const {engine, inventory, rename, check, restart} = await legacyApp();
		const first = async (reverse: boolean, context = engine) => {
			const [change] = await context.names(check, new AppEmojiNamesRequest(app, pack.id, reverse));
			expect(change?.id).toBe(inventory[0].id);
			return context.names(check, new AppEmojiNamesRequest(app, pack.id, reverse, [change]));
		};
		if (restore) { await first(false); }
		rename.mockImplementationOnce(async (_id, name) => {
			inventory[0].name = name;
			throw new Error("Lost response");
		}).mockRejectedValueOnce(new Error("Interrupted before write"));
		await expect(first(restore)).rejects.toThrow("Preview again");
		await expect(first(!restore)).rejects.toThrow("Preview again");
		const next = restart();
		await next.scan([1]);
		expect(next.lookup(1, plate)).toEqual(inventory[0]);
		await first(!restore, next);
		expect(inventory[0].name === "iron_plate").toBe(restore);
	});
});
