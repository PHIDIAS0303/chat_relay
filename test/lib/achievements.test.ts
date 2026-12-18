import {afterEach, describe, expect, it, vi} from "vitest";
import {achievementLookup, previewIcon, previewIconLookup} from "../../lib/achievements.js";

const png = "iVBORw0KGgo=";
const locale = [
	"[achievement-name]", "getting-on-track=Getting on track", "no-image=Test",
	"[achievement-description]", "getting-on-track=Build a locomotive.", "no-image=Build __1__",
].join("\n");

vi.mock("node:fs/promises", async original => ({
	...await original<typeof import("node:fs/promises")>(),
	readFile: async (path: string) => {
		path = path.replaceAll("\\", "/");
		if (path === "client/base/graphics/achievement/getting-on-track.png") { return Buffer.from(png, "base64"); }
		if (path === "base/locale/en/base.cfg") { return locale; }
		if (path === "base/graphics/achievement/getting-on-track.png") { return Buffer.from(png, "base64"); }
		throw new Error("Missing optional data");
	},
}));

describe("achievement preview artwork", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.useRealTimers();
	});

	it("uses the configured client on a headless installation without contacting any hosts", async () => {
		vi.stubEnv("CHAT_RELAY_FACTORIO_DATA", "client");
		const request = vi.fn();
		const lookup = previewIconLookup(() => [1], request);
		expect(await lookup()).toBe(png);
		expect(await previewIcon((...parts) => ["headless", ...parts].join("/"))).toBe(png);
		expect(request).not.toHaveBeenCalled();
	});

	it("shares one lookup and ignores offline hosts, missing graphics and invalid responses", async () => {
		const request = vi.fn(async (id: number) => {
			if (id === 1) { throw new Error("Host offline"); }
			if (id === 2) { return {}; }
			return {icon: id === 3 ? "invalid" : png};
		});
		const lookup = previewIconLookup(() => [1, 2, 3, 4], request);
		expect(await Promise.all([lookup(), lookup()])).toEqual([png, png]);
		expect(request).toHaveBeenCalledTimes(4);
	});

	it("rechecks a cached miss when a game with artwork comes online", async () => {
		const running: number[] = [];
		const request = vi.fn().mockResolvedValue({icon: png});
		const lookup = previewIconLookup(() => running, request);
		expect(await lookup()).toBeUndefined();
		running.push(7);
		expect(await lookup()).toBe(png);
		expect(request).toHaveBeenCalledExactlyOnceWith(7);
	});

	it("falls back when a host stalls and retries after the cache expires", async () => {
		vi.useFakeTimers();
		const request = vi.fn().mockReturnValueOnce(new Promise(() => {})).mockResolvedValue({icon: png});
		const lookup = previewIconLookup(() => [1], request);
		const pending = lookup();
		await vi.advanceTimersByTimeAsync(1500);
		expect(await pending).toBeUndefined();
		expect(await lookup()).toBeUndefined();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(await lookup()).toBe(png);
	});
});

describe("achievement metadata", () => {
	it("shares the installed catalog across unlocks and tolerates missing artwork", async () => {
		const path = vi.fn((...parts: string[]) => parts.join("/"));
		const lookup = achievementLookup(path);
		const cards = await Promise.all([lookup("getting-on-track"), lookup("no-image")]);
		expect(cards).toEqual([
			{title: "Getting on track", description: "Build a locomotive.", icon: png},
			{title: "Test"},
		]);
		expect(path.mock.calls.filter(parts => parts[0] === "base" && parts[1] === "locale")).toHaveLength(1);
	});

	it("never looks up an unknown prototype as a file", async () => {
		const path = vi.fn((...parts: string[]) => parts.join("/"));
		const lookup = achievementLookup(path);
		expect(await lookup("factory-builder")).toEqual({title: "Factory builder"});
		await lookup("../../secret");
		expect(path.mock.calls.every(parts => parts[1] === "locale")).toBe(true);
	});
});
