import {expect, it, onTestFinished} from "vitest";
import {connectGraphics} from "../../lib/graphics.js";
import {mockLogger} from "../logger.js";
import {pack, plate, replay} from "./graphicsFixture.js";

const publication = {packId: pack.id, revision: "a1", fingerprint: "f1"};
const library = {
	catalog: (id: number) => (id === pack.id ? publication : undefined),
	onCatalogChanged: () => () => {},
	openSnapshot: async () => replay(),
};

it.each([
	{name: "asset_library", api: {...library, assetLibraryProvider: library}},
	// The plugin's name before 0.8.0. It did not offer the library as a property.
	{name: "graphics", api: library},
])("finds the artwork of a plugin called $name", async ({name, api}) => {
	const logger = mockLogger();
	const connection = await connectGraphics({
		logger,
		plugins: {
			checkEnabled: (wanted: string) => wanted === name,
			waitFor: async (wanted: string) => (wanted === name ? api : undefined),
		},
		controller: {
			config: new Map([["controller.default_mod_pack_id", pack.id]]), modPacks: new Map([[pack.id, pack]]),
		},
	} as never);
	onTestFinished(() => connection?.close());
	const snapshot = await connection!.forPack(pack.id).snapshot();
	const names = (await snapshot.getInventory([plate.category])).map(row => row.name);
	expect(names).toContain(plate.id);
	expect(logger.warn).not.toHaveBeenCalled();
});
