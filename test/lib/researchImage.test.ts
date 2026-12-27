import {Check as matches} from "@sinclair/typebox/value";
import {PNG} from "pngjs";
import {expect, it, vi} from "vitest";
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import {ImageExportRequest} from "../../lib/iconMessages.js";
import {SAMPLE_TECHNOLOGY_ID as name} from "../../lib/iconPack.js";
import {pixelDigest} from "../../lib/iconTiles.js";
import {decode, pack, publishing, replay} from "./graphicsFixture.js";
import fixture from "../fixtures/chat-relay-v1.json" with {type: "json"};

function technology() {
	return replay(fixture.icons.map(row => (row.type === "technology" ? {...row, name} : row)));
}

function native(size: number) {
	const png = new PNG({width: size, height: size});
	let seed = 42;
	// Use incompressible artwork to exercise the preview's wire limit.
	for (let i = 0; i < png.data.length; i++) {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		png.data[i] = seed >>> 24;
	}
	const bytes = PNG.sync.write(png);
	return {
		source: "enhanced" as const, width: size, height: size, digest: pixelDigest(png),
		toPNG: vi.fn(async () => bytes), toRGBA: async () => png.data,
	};
}

it.for([256, 260, 272])("preserves %ipx research PNG bytes across previews and announcements", async size => {
	const art = native(size);
	const getNativeIcon = vi.fn(async () => art);
	const reader = technology();
	const {provider} = publishing({...reader, getNativeIcon});
	const images = exportedIconLookup(".", provider, vi.fn());
	const original = (await reader.getInventory(["technology"]))[0];
	expect(original.digest).not.toBe(art.digest);
	const preview = await images.preview(pack);
	const bytes = await art.toPNG();
	expect(preview.researchIcon === bytes.toString("base64")).toBe(true);
	expect(preview.researchIcon!.length).toBeGreaterThan(131072);
	const schema = ImageExportRequest.Response.jsonSchema;
	expect(matches(schema, preview)).toBe(true);
	expect(matches(schema, {...preview, achievementIcon: preview.researchIcon})).toBe(false);
	expect(matches(schema, {...preview, ironPlateIcon: preview.researchIcon})).toBe(false);
	expect(await images.icon(pack, "technology", name)).toBe(preview.researchIcon);
	expect(await images.icon(pack, "technology", "not-in-catalog")).toBeUndefined();
	expect(getNativeIcon).toHaveBeenCalledExactlyOnceWith({type: "technology", name});
	expect((await reader.getInventory(["technology"]))[0]).toEqual(original);
});

it("keeps the approved capped image for an older service or an unavailable native variant", async () => {
	const reader = technology();
	const unsupported = Object.assign(new Error("old service"), {code: "INCOMPATIBLE_SERVICE"});
	for (const getNativeIcon of [undefined, async () => undefined, async () => { throw unsupported; }]) {
		const {provider} = publishing({...reader, getNativeIcon});
		const warn = vi.fn();
		const images = exportedIconLookup(".", provider, warn);
		expect(decode((await images.icon(pack, "technology", name))!).width).toBe(128);
		expect(warn).not.toHaveBeenCalled();
	}
});

it("rejects unverified bytes, bounds the PNG before decoding and recovers on a later read", async () => {
	const art = native(260);
	const wrong = {...art, digest: "a".repeat(64)};
	const huge = {...art, width: 2049, height: 2049, toPNG: vi.fn()};
	const oversize = {...art, toPNG: async () => Buffer.alloc(1024 * 1024)};
	const malformed = {...art, toPNG: async () => Buffer.from("not a PNG")};
	const getNativeIcon = vi.fn().mockResolvedValueOnce(wrong).mockResolvedValueOnce(huge)
		.mockResolvedValueOnce(oversize).mockResolvedValueOnce(malformed)
		.mockResolvedValueOnce({...art, width: 256, height: 256}).mockResolvedValueOnce(art);
	const {provider} = publishing({...technology(), getNativeIcon});
	const images = exportedIconLookup(".", provider, vi.fn());
	for (let i = 0; i < 5; i++) {
		expect(decode((await images.icon(pack, "technology", name))!).width).toBe(128);
	}
	expect(huge.toPNG).not.toHaveBeenCalled();
	expect(decode((await images.icon(pack, "technology", name))!).width).toBe(260);
});

it("does not send or cache a native read revoked while downloading pixels", async () => {
	const art = native(260);
	const reader = technology();
	const {provider, publish} = publishing({...reader, getNativeIcon: async () => art});
	const images = exportedIconLookup(".", provider, vi.fn());
	const bytes = await art.toPNG();
	art.toPNG.mockImplementationOnce(async () => {
		publish(technology());
		return bytes;
	});
	expect(await images.icon(pack, "technology", name)).toBeUndefined();
	expect(decode((await images.icon(pack, "technology", name))!).width).toBe(128);
});
