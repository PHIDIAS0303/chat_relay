import {AssetLibrary} from "@solarcloud7/clusterio-asset-library";
import {expect, it, vi} from "vitest";
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import {pack, plate, publishing, replay} from "./graphicsFixture.js";

function setup() {
	const reader = replay();
	const control = publishing(reader);
	const warn = vi.fn();
	const images = exportedIconLookup("static", control.provider, warn);
	return {...control, reader, images, written: () => warn.mock.calls.flat()};
}
const CATALOG = `[Chat Relay] The artwork catalog for mod pack ${pack.id} is unavailable. Reason: `;
const ICON = `[Chat Relay] Some artwork for mod pack ${pack.id} is unavailable. Reason: `;

it("logs once why a mod pack has no catalog, and again after it worked", async () => {
	const {images, open, publish, written} = setup();
	open.mockRejectedValue(new Error("service offline"));
	expect(await images.catalog(pack)).toBeUndefined();
	expect(await images.icon(pack, "item", plate.id)).toBeUndefined();
	expect(written()).toEqual([`${CATALOG}service offline`]);
	open.mockResolvedValueOnce(replay());
	expect(await images.catalog(pack)).toBeDefined();
	publish(replay());
	expect(await images.catalog(pack)).toBeUndefined();
	expect(written()).toEqual([`${CATALOG}service offline`, `${CATALOG}service offline`]);
});

it("falls back to text even if a catalog error cannot be converted to a string", async () => {
	const {images, open, written} = setup();
	open.mockRejectedValue(Object.create(null));
	expect(await images.icon(pack, "item", plate.id)).toBeUndefined();
	expect(written()).toEqual([`${CATALOG}unknown error`]);
});

it("logs a different reason for the same mod pack", async () => {
	const {images, open, written} = setup();
	open.mockRejectedValueOnce(new Error("service offline")).mockRejectedValueOnce(new Error("access denied"));
	expect(await images.catalog(pack)).toBeUndefined();
	expect(await images.catalog(pack)).toBeUndefined();
	expect(written()).toEqual([`${CATALOG}service offline`, `${CATALOG}access denied`]);
});

it("logs why a catalog cannot be followed", async () => {
	const {images, provider, written} = setup();
	vi.spyOn(provider, "forPack").mockImplementation(() => { throw new Error("connection closed"); });
	expect(await images.prepare(pack)).toBeUndefined();
	expect(await images.prepare(pack)).toBeUndefined();
	expect(written()).toEqual([`${CATALOG}connection closed`]);
});

it("logs the first damaged image of a mod pack", async () => {
	const {images, reader, written} = setup();
	const asset = (await reader.getIcon({type: "item", name: plate.id}))!;
	reader.getIcon.mockResolvedValue({...asset, toRGBA: async () => Buffer.alloc(1)});
	expect(await images.icon(pack, "item", plate.id)).toBeUndefined();
	expect(await images.icon(pack, "achievement", "first-step")).toBeUndefined();
	expect(written()).toEqual([`${ICON}item ${plate.id}, unexpected image`]);
});

it("logs why the image of a selected emoji could not be read", async () => {
	const {images, reader, written} = setup();
	const revision = (await images.prepare(pack))!;
	reader.getIcon.mockRejectedValue(new Error("service offline"));
	expect(await images.selection(pack, [plate], revision)).toEqual([{ref: plate}]);
	expect(written()).toEqual([`${ICON}item ${plate.id}, service offline`]);
});

it("stays quiet when a catalog is replaced while it is read, or has no artwork", async () => {
	const {images, reader, publish, written} = setup();
	const asset = (await reader.getIcon({type: "item", name: plate.id}))!;
	reader.getIcon.mockResolvedValueOnce({...asset, toRGBA: async () => {
		publish(replay([]));
		return asset.toRGBA();
	}});
	expect(await images.icon(pack, "item", plate.id)).toBeUndefined();
	expect(await images.catalog(pack)).toBeUndefined();
	expect(written()).toEqual([]);
});

/** The real library, connected to a Graphics plugin that can withdraw its catalog. */
async function graphics() {
	const reader = {...replay(), identity: "one"};
	let publication: object | undefined;
	let changed = () => {};
	const publish = (next?: object) => {
		publication = next;
		changed();
	};
	const openSnapshot = vi.fn(async (_publication: object) => reader);
	/** Graphics takes back a catalog that it cannot read, says so, and only then throws. */
	const refuse = async () => {
		publish();
		throw new Error("service refused the token");
	};
	const plugin = {
		catalog: () => publication, openSnapshot,
		onCatalogChanged(listener: () => void) {
			changed = listener;
			return () => {};
		},
	};
	const controller = {
		modPacks: new Map([[pack.id, pack]]), instances: new Map(),
		config: new Map([["controller.default_mod_pack_id", pack.id]]),
	};
	const connection = await AssetLibrary.connect({
		controller, plugins: {checkEnabled: () => true, waitFor: async () => plugin},
	});
	const warn = vi.fn();
	const images = exportedIconLookup("static", connection, warn);
	const offer = () => publish({packId: pack.id, revision: "1", fingerprint: "1"});
	offer();
	return {images, reader, openSnapshot, refuse, offer, publish, written: () => warn.mock.calls.flat()};
}

it("logs why a catalog was withdrawn when the service refused it", async () => {
	const {images, openSnapshot, refuse, offer, written} = await graphics();
	const line = `${CATALOG}service refused the token`;
	openSnapshot.mockImplementation(refuse);
	expect(await Promise.all([images.catalog(pack), images.preview(pack)])).toMatchObject([undefined, {research: 0}]);
	expect(written()).toEqual([line]);
	// There is no artwork to read now, and still none when the same thing happens again.
	expect(await images.catalog(pack)).toBeUndefined();
	offer();
	expect(await images.catalog(pack)).toBeUndefined();
	expect(written()).toEqual([line]);
});

it("logs why a catalog was withdrawn while its images were read", async () => {
	const {images, reader, refuse, written} = await graphics();
	reader.getIcon.mockImplementation(refuse);
	expect(await images.icon(pack, "item", plate.id)).toBeUndefined();
	expect(await images.catalog(pack)).toBeUndefined();
	expect(written()).toEqual([`${CATALOG}service refused the token`]);
});

it("stays quiet when a refused catalog has already been replaced, also once its artwork is removed", async () => {
	const {images, openSnapshot, offer, publish, written} = await graphics();
	openSnapshot.mockImplementationOnce(async () => {
		offer();
		throw new Error("replaced");
	});
	expect(await images.catalog(pack)).toBeDefined();
	publish();
	expect(await images.catalog(pack)).toBeUndefined();
	expect(written()).toEqual([]);
});

it("logs a damaged image once per mod pack, however many packs take turns, and again for a new catalog", async () => {
	const ids = [pack.id, 43, 44];
	const reader = replay();
	reader.getIcon.mockRejectedValue(new Error("damaged"));
	const {provider, publish} = publishing(reader, ids);
	const warn = vi.fn();
	const images = exportedIconLookup("static", provider, warn);
	const readAll = async () => {
		for (const id of ids) { await images.icon({...pack, id}, "item", plate.id); }
	};
	await readAll();
	await readAll();
	expect(warn).toHaveBeenCalledTimes(3);
	publish(reader);
	await readAll();
	expect(warn).toHaveBeenCalledTimes(6);
});
