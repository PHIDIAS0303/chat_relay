import {AssetLibrary} from "@solarcloud7/clusterio-asset-library";
import {afterEach, expect, it, vi} from "vitest";

afterEach(() => {
	vi.doUnmock("@solarcloud7/clusterio-asset-library");
	vi.restoreAllMocks();
	vi.resetModules();
});

async function connect() {
	const {connectGraphics} = await import("../../lib/graphics.js");
	const warn = vi.fn();
	expect(await connectGraphics({controller: {}, logger: {warn}} as never)).toBeNull();
	return warn.mock.calls.flat();
}

it("logs why the Asset Library could not connect", async () => {
	vi.spyOn(AssetLibrary, "connect").mockRejectedValue(new Error("Graphics is too old"));
	expect(await connect()).toEqual([
		"[Chat Relay] Asset Library connection failed. Icons are disabled. Reason: Graphics is too old",
	]);
});

it("logs why a broken Asset Library did not load", async () => {
	vi.resetModules();
	vi.doMock("@solarcloud7/clusterio-asset-library", () => { throw new Error("sharp is missing"); });
	const written = await connect();
	expect(written).toHaveLength(1);
	expect(written[0]).toMatch(/^\[Chat Relay\] Asset Library failed to load\. Icons are disabled\. Reason: /);
	// Vitest puts an error of its own around the one of the module.
	expect(written[0]).toMatch(/\(sharp is missing\)$/);
});
