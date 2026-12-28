import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import {Check as matches} from "@sinclair/typebox/value";
import {describe, expect, it, vi} from "vitest";
import {RemoveAppIconRequest, RemoveServerIconRequest} from "../../../index.js";
import {IconRegistry} from "../../../lib/iconRegistry.js";
import {IconReportSchema} from "../../../lib/iconReport.js";
import {replay} from "../graphicsFixture.js";
import {app, catalog, catalogIcons, directory, planet, plate, setup, temporaryCatalog, tile} from "./setup.js";

temporaryCatalog();

describe("Registries written by 2.2", () => {
	type SavedIcons = Awaited<ReturnType<IconRegistry["read"]>>;
	const guild = "223456789012345678";
	const refs = [
		{category: "item", id: plate.id}, {category: "space-location", id: planet.id},
		{category: "entity", id: "steel-chest"}, {category: "virtual-signal", id: "signal-a"},
		{category: "fluid", id: "crude-oil"},
	] as const;
	const icons = [
		...catalogIcons, tile("entity", "steel-chest", "spidertron", "container"),
		tile("virtual-signal", "signal-a", "orbit"), tile("fluid", "crude-oil", "shared"),
	];

	it.each([undefined, guild])("restores, reports and removes every category for %s", async serverId => {
		catalog.publish(replay(icons));
		const {state, inventory, restart, create} = setup();
		const digests = new Map((await replay(icons).getInventory(icons.map(icon => icon.category)))
			.map(row => [`${row.category}/${row.name}`, row.digest]));
		const bindings: SavedIcons["bindings"] = refs.map(ref => ({
			packId: 77, ...ref, digest: digests.get(`${ref.category}/${ref.id}`)!,
			// 2.2 stored the standard export files here. Those revisions never match a catalog.
			revision: JSON.stringify([77, "metadata.json", "spritesheet.png"]),
		}));
		bindings.push({...bindings[0], quality: "legendary"});
		const named = refs.map((ref, i) => ({
			digest: bindings[i].digest, emojiId: `90000000000000000${i}`, name: `saved_${i}`,
		}));
		const suffix = serverId ? `-${serverId}` : "";
		await writeFile(join(directory, `chat-relay-icons-${app}${suffix}.json`), JSON.stringify({
			version: 1, applicationId: app, ...(serverId ? {serverId} : {}), icons: named, bindings,
		}));
		const emojis = named.map(({emojiId, name}) => ({id: emojiId, name, canRename: true}));
		if (!serverId) { inventory.push(...emojis); }
		const remove = vi.fn(async () => {});
		state.session = {...state.session, remove, server: {
			create: (_id, name, png) => create(name, png), remove, inventory: async () => ({
				id: guild, name: "Factory", applicationId: app, capacity: 50, used: 5, canCreate: true, emojis,
			}),
		}};
		const engine = restart();
		const report = await engine.doctor({packId: 77}, serverId);
		expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
		const saved = report.rows.filter(row => row.emojiName);
		expect(saved.map(row => row.category).sort()).toEqual(refs.map(ref => ref.category).sort());
		for (const [i, ref] of refs.entries()) {
			expect(engine.lookup(1, ref, serverId)).toMatchObject({id: named[i].emojiId});
			const row = saved.find(r => r.category === ref.category)!;
			expect(row.removal).toMatchObject({entries: i ? 1 : 2, packs: 1});
			const args = [app, row.emojiId!, row.emojiName!, 77, ref, row.removal!.fingerprint] as const;
			await (serverId
				? engine.removeServerIcon(vi.fn(), new RemoveServerIconRequest(...args, serverId, "Factory"))
				: engine.removeAppIcon(vi.fn(), new RemoveAppIconRequest(...args)));
			expect(engine.lookup(1, ref, serverId)).toBeUndefined();
		}
		expect(remove.mock.calls.map(call => call.at(serverId ? 1 : 0))).toEqual(named.map(icon => icon.emojiId));
		expect(create).not.toHaveBeenCalled();
	});
});
