import {Check as matches} from "@sinclair/typebox/value";
import {describe, expect, it, vi} from "vitest";
import {
	plugin, RemoveAppIconRequest, REMOVE_APP_ICON_PERMISSION, RemoveServerIconRequest, REMOVE_SERVER_ICON_PERMISSION,
} from "../../../index.js";
import {IconRegistry} from "../../../lib/iconRegistry.js";
import {IconReportSchema} from "../../../lib/iconReport.js";
import {checkedUser} from "../../fakes.js";
import {replay} from "../graphicsFixture.js";
import {
	admin, app, catalog, directory, plate, removalSetup, serverId, temporaryCatalog, tile, unit, withServer,
} from "./setup.js";

temporaryCatalog();

describe("Removing an individual app icon", () => {
	it("requires a dedicated permission and rejects server, bulk and incomplete requests", async () => {
		const {request} = await removalSetup();
		const checkPermission = vi.fn();
		RemoveAppIconRequest.permission(checkedUser({checkPermission}));
		expect(checkPermission.mock.calls.flat()).toEqual([
			"core.controller.get_config", "core.mod_pack.list", "chat_relay.channel.check",
			"core.controller.update_config", "chat_relay.icons.manage", REMOVE_APP_ICON_PERMISSION,
		]);
		expect(plugin.permissions).toContainEqual(expect.objectContaining({
			name: REMOVE_APP_ICON_PERMISSION, grantByDefault: false,
		}));
		expect(plugin.messages).toContain(RemoveAppIconRequest);
		const json = JSON.parse(JSON.stringify(request));
		expect(matches(RemoveAppIconRequest.jsonSchema, json)).toBe(true);
		expect(RemoveAppIconRequest.fromJSON(json)).toEqual(request);
		for (const extra of [{serverId: app}, {ref: [plate]}, {ref: {...plate, quality: "epic"}},
			{fingerprint: ""}, {id: "bad"}, {oldName: ""}]) {
			expect(matches(RemoveAppIconRequest.jsonSchema, {...json, ...extra})).toBe(false);
		}
	});

	it("counts every linked entry and pack before the emoji is removed", async () => {
		const {report, request} = await removalSetup();
		const row = report.rows.find(({emojiId}) => emojiId === request.id);
		expect(row?.removal).toMatchObject({entries: 3, packs: 2});
	});

	it("removes one slot, all its bindings and no others, then permits a fresh add", async () => {
		const {engine, restart, request, check, remove, report, registry, alias} = await removalSetup();
		const queued = await engine.plan(admin, 1, [plate]);
		const other = engine.lookup(1, unit);
		await engine.removeAppIcon(check, request);
		expect(remove.mock.calls).toEqual([[request.id]]);
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(engine.lookup(1, alias)).toBeUndefined();
		expect(engine.lookup(2, plate)).toBeUndefined();
		expect(engine.lookup(1, unit)).toEqual(other);
		expect((await registry.read()).bindings.map(b => b.id)).toEqual([unit.id]);
		await expect(engine.apply(admin, queued.id)).rejects.toThrow();
		const fresh = restart();
		const after = await fresh.doctor({packId: 77});
		expect(after.remaining).toBe(report.remaining! + 1);
		expect(after.rows.find(row => row.id === plate.id)?.state).toBe("new");
		await expect(fresh.removeAppIcon(check, request)).rejects.toThrow();
		expect(remove).toHaveBeenCalledOnce();
		await fresh.apply(admin, (await fresh.plan(admin, 1, [plate])).id);
		expect(fresh.lookup(1, plate)?.name).toBe("iron_plate");
	});

	it.each(["changed", "unused"])("frees the slot of an emoji whose artwork is %s", async state => {
		const {engine, check, remove, registry, inventory} = await removalSetup();
		const [old] = inventory;
		catalog.publish(replay([tile("item", unit.id, "shared"),
			...(state === "changed" ? [tile("item", plate.id, "nauvis")] : [])]));
		const report = await engine.doctor({packId: 77});
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
		const row = report.rows.find(r => r.id === plate.id)!;
		expect(row).toMatchObject({state, emojiId: old.id, emojiName: old.name, removal: {entries: 3, packs: 2}});
		const args = [app, old.id, old.name, 77, {category: "item", id: plate.id}] as const;
		await expect(engine.removeAppIcon(check, new RemoveAppIconRequest(...args, "f".repeat(64)))).rejects.toThrow();
		await engine.removeAppIcon(check, new RemoveAppIconRequest(...args, row.removal!.fingerprint));
		expect(remove.mock.calls).toEqual([[old.id]]);
		expect((await registry.read()).bindings.map(b => b.id)).toEqual([unit.id]);
		const after = await engine.doctor({packId: 77});
		expect(after.remaining).toBe(report.remaining! + 1);
		expect(after.rows.find(r => r.id === plate.id)?.state).toBe(state === "changed" ? "new" : undefined);
	});

	it("refuses stale aliases, mismatched IDs and external or renamed emojis", async () => {
		const {engine, check, request, inventory, remove, registry} = await removalSetup();
		for (const change of [{applicationId: "123456789012345679"}, {packId: 99}, {id: inventory[1].id},
			{ref: unit}, {oldName: "other"}, {fingerprint: "f".repeat(64)}]) {
			const stale = {...request, ...change} as RemoveAppIconRequest;
			await expect(engine.removeAppIcon(check, stale)).rejects.toThrow();
		}
		inventory[0].name = "changed";
		await expect(engine.removeAppIcon(check, request)).rejects.toThrow();
		inventory[0].name = request.oldName;
		const data = await registry.read();
		data.bindings.push({...data.bindings[0], packId: 101});
		await registry.write(data);
		await expect(engine.removeAppIcon(check, request)).rejects.toThrow();
		expect(remove).not.toHaveBeenCalled();
	});

	it("rechecks the operator and session immediately before deletion", async () => {
		const {engine, request, remove, list, state, inventory} = await removalSetup();
		let allowed = true;
		const check = () => { if (!allowed) { throw new Error("revoked"); } };
		list.mockImplementationOnce(async () => { allowed = false; return inventory; });
		await expect(engine.removeAppIcon(check, request)).rejects.toThrow();
		allowed = true;
		list.mockImplementationOnce(async () => {
			state.session = {...state.session, generation: Symbol("replacement")};
			return inventory;
		});
		await expect(engine.removeAppIcon(check, request)).rejects.toThrow();
		expect(remove).not.toHaveBeenCalled();
	});

	it.each(["reply", "write"])("never retries a DELETE after a lost %s", async fault => {
		const {engine, check, inventory, request, remove, registry} = await removalSetup();
		const before = await registry.read();
		if (fault === "reply") {
			remove.mockImplementationOnce(async () => { inventory.shift(); throw new Error("private"); });
		} else {
			vi.spyOn(IconRegistry.prototype, "write").mockRejectedValueOnce(new Error("private"));
		}
		await expect(engine.removeAppIcon(check, request)).rejects.toThrow(/Refresh/);
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(await registry.read()).toEqual(before);
		const report = await engine.doctor({packId: 77});
		expect(report.rows.find(row => row.id === plate.id)?.state).toBe("missing");
		await expect(engine.removeAppIcon(check, request)).rejects.toThrow();
		expect(remove).toHaveBeenCalledOnce();
	});
});

describe("Server emoji synchronization", () => {
	it("requires dedicated server removal access and an explicit server target", async () => {
		const {request} = await removalSetup();
		const checkPermission = vi.fn();
		RemoveServerIconRequest.permission(checkedUser({checkPermission}));
		expect(checkPermission.mock.calls.flat()).toEqual([
			"core.controller.get_config", "core.mod_pack.list", "chat_relay.channel.check",
			"core.controller.update_config", "chat_relay.icons.manage", "chat_relay.server_emojis.manage",
			REMOVE_SERVER_ICON_PERMISSION,
		]);
		expect(plugin.permissions).toContainEqual(expect.objectContaining({
			name: REMOVE_SERVER_ICON_PERMISSION, grantByDefault: false,
		}));
		expect(plugin.messages).toContain(RemoveServerIconRequest);
		const json = {...request, serverId, serverName: "Factory"};
		expect(matches(RemoveServerIconRequest.jsonSchema, json)).toBe(true);
		expect(RemoveServerIconRequest.fromJSON(json)).toEqual(json);
		expect(matches(RemoveServerIconRequest.jsonSchema, request)).toBe(false);
		expect(matches(RemoveAppIconRequest.jsonSchema, json)).toBe(false);
	});

	it("rechecks each server slot, its aliases and permissions without touching the app", async () => {
		const {engine, state, server, registry} = withServer();
		const remove = vi.fn(async (_guild: string, id: string) => {
			server.emojis = server.emojis.filter(e => e.id !== id);
		});
		state.session.server!.remove = remove;
		state.session.remove = vi.fn();
		const source = {packId: 77};
		await engine.apply(admin, (await engine.plan(admin, source, [plate])).id);
		const refs = [plate, {...plate, id: "copy"}, unit];
		await engine.apply(admin, (await engine.plan(admin, source, refs, serverId)).id);
		const appData = await registry.read();
		const read = async () => (await engine.doctor(source, serverId)).rows.find(row => row.id === plate.id)!;
		expect((await read()).removal).toBeUndefined();
		const first = server.emojis[0];
		first.canRename = true;
		const row = await read();
		expect(row.removal).toMatchObject({entries: 2, packs: 1});
		const request = new RemoveServerIconRequest(app, first.id, first.name, 77,
			{category: "item", id: plate.id}, row.removal!.fingerprint, serverId, server.name);
		const check = vi.fn();
		first.canRename = false;
		await expect(engine.removeServerIcon(check, request)).rejects.toThrow();
		first.canRename = true;
		server.name = "Changed";
		await expect(engine.removeServerIcon(check, request)).rejects.toThrow();
		server.name = request.serverName;
		await expect(engine.removeServerIcon(() => { throw new Error("Revoked"); }, request)).rejects.toThrow();
		expect(remove).not.toHaveBeenCalled();
		await engine.removeServerIcon(check, request);
		await expect(engine.removeServerIcon(check, request)).rejects.toThrow();
		expect(remove).toHaveBeenCalledExactlyOnceWith(serverId, first.id);
		expect(state.session.remove).not.toHaveBeenCalled();
		expect(await registry.read()).toEqual(appData);
		expect(engine.lookup(1, plate, serverId)).toEqual(engine.lookup(1, plate));
		expect((await new IconRegistry(directory, app, serverId).read()).bindings).toMatchObject([{id: unit.id}]);
	});
});
