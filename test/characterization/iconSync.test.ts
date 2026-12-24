import {describe, expect, it, vi} from "vitest";
import {AppEmojiNamesRequest} from "../../index.js";
import {replay} from "../lib/graphicsFixture.js";
import {
	admin, app, catalog, catalogIcons, elsewhere, plate, setup, target, temporaryCatalog, unit,
} from "../lib/iconSync/setup.js";

// What the emoji sync does today, seen through its public methods, Discord's emoji list and what is uploaded.
// lib/iconSync.ts can be split without a change here.

temporaryCatalog();

describe("A review", () => {
	it("ends the earlier one of the same operator, which can then no longer be applied", async () => {
		const {engine, create} = setup();
		const first = await engine.plan(admin, target, [plate]);
		const second = await engine.plan(admin, target, [unit]);
		await expect(engine.apply(admin, first.id)).rejects.toThrow("Unknown icon review");
		expect(create).not.toHaveBeenCalled();
		await expect(engine.apply(admin, second.id)).resolves.toMatchObject({
			created: 1, rows: [{action: "create", ...unit}],
		});
	});

	it("is refused while the bot is disconnected", async () => {
		const {engine, state, list} = setup();
		Object.assign(state, {session: undefined});
		await expect(engine.plan(admin, target, [plate])).rejects.toThrow("Disconnected bot");
		expect(list).not.toHaveBeenCalled();
	});

	it("is refused when another bot connects while it waits its turn", async () => {
		const {engine, state, list} = setup();
		const reading = Promise.withResolvers<[]>();
		list.mockReturnValueOnce(reading.promise);
		const report = engine.doctor(target);
		await vi.waitFor(() => expect(list).toHaveBeenCalledOnce());
		const review = engine.plan(admin, target, [plate]);
		const refused = expect(review).rejects.toThrow("Bot changed before review");
		state.session = {...state.session, generation: Symbol("another bot")};
		reading.resolve([]);
		await expect(report).rejects.toThrow();
		await refused;
		expect(list).toHaveBeenCalledOnce();
	});
});

describe("Readable emoji names", () => {
	it("are not planned when new artwork is published while Discord's emojis are read", async () => {
		const {engine, state, list, inventory} = setup();
		state.session.rename = async (id, name) => ({id, name});
		const names = () => engine.names(() => {}, new AppEmojiNamesRequest(app, target.packId, false));
		expect(await names()).toEqual([]);
		list.mockImplementationOnce(async () => {
			catalog.publish(replay(catalogIcons));
			return inventory;
		});
		await expect(names()).rejects.toThrow("Could not confirm app emoji names. Preview again before retrying.");
	});
});

describe("The list of external emojis", () => {
	it("is refused when Discord names one emoji twice", async () => {
		const {engine, state, inventory} = setup();
		state.session.rename = async (id, name) => ({id, name});
		inventory.push({id: elsewhere, name: "logo"});
		await expect(engine.external(() => {})).resolves.toMatchObject({emojis: [{id: elsewhere, name: "logo"}]});
		inventory.push({id: elsewhere, name: "banner"});
		await expect(engine.external(() => {})).rejects.toThrow("Could not check external emojis.");
	});
});
