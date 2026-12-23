import {describe, expect, it, vi} from "vitest";
import {achievementLookup} from "../../lib/achievements.js";

const locale = [
	"[achievement-name]", "getting-on-track=Getting on track", "no-image=Test",
	"[achievement-description]", "getting-on-track=Build a locomotive.", "no-image=Build __1__",
].join("\n");

vi.mock("node:fs/promises", async original => ({
	...await original<typeof import("node:fs/promises")>(),
	readFile: async (path: string) => {
		path = path.replaceAll("\\", "/");
		if (path === "base/locale/en/base.cfg") { return locale; }
		throw new Error("Missing optional data");
	},
}));

describe("achievement metadata", () => {
	it("shares locale across unlocks and never reads client artwork", async () => {
		const path = vi.fn((...parts: string[]) => parts.join("/"));
		const lookup = achievementLookup(path);
		const cards = await Promise.all([lookup("getting-on-track"), lookup("no-image")]);
		expect(cards).toEqual([
			{title: "Getting on track", description: "Build a locomotive."},
			{title: "Test"},
		]);
		expect(path.mock.calls.every(parts => parts[1] === "locale")).toBe(true);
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
