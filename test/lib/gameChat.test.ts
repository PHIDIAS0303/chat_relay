import {describe, expect, it} from "vitest";
import {ChatFromDiscordEvent} from "../../index.js";
import {gameChatLine} from "../../lib/gameChat.js";
import {auditChange, batches, GAME_PREFIX, wireOf} from "../../lib/settings.js";
import {exportSettings, parseSeed, parseSettings} from "../../lib/transfer.js";

describe("Discord messages in Factorio", () => {
	it.each([
		[undefined, "[discord] Ada: hello"],
		["[DC]", "[DC] Ada: hello"],
		["[Discord]", "[Discord] Ada: hello"],
		["", "Ada: hello"],
		["[color=red]", "[discord] Ada: hello"],
		["[Our Discord]", "[discord] Ada: hello"],
	] as const)("prints an incoming event with prefix %j", (prefix, expected) => {
		const event = ChatFromDiscordEvent.fromJSON({author_name: "Ada", message: "hello", prefix});
		expect(gameChatLine(event.prefix, event.author_name, event.message)).toBe(expected);
	});

	it("distinguishes a missing setting from an explicit clear across CLI, seed and audit", () => {
		expect(exportSettings(null, {}).in_game_prefix).toBe("[discord]");
		const edits = parseSettings(null, {"in-game-prefix": "clear"}, true);
		const controller = exportSettings(null, batches(edits).get(null));
		expect(controller.in_game_prefix).toBeNull();
		expect(parseSeed({version: 1, controller: {in_game_prefix: null}}, [])).toEqual(edits);
		expect(JSON.parse(auditChange("Controller", GAME_PREFIX, null, "[DC]")!))
			.toMatchObject({before: '"[DC]"', after: "No prefix"});
	});

	it("distinguishes a literal label from clearing the prefix in the review and log", () => {
		expect(JSON.parse(auditChange("Controller", GAME_PREFIX, "No prefix", null)!))
			.toMatchObject({before: "No prefix", after: '"No prefix"'});
	});

	it("distinguishes a legacy prefix using the fallback from an explicit reset in the log", () => {
		expect(JSON.parse(auditChange("Controller", GAME_PREFIX, "[discord]", "[Our Discord]")!))
			.toMatchObject({before: 'Invalid prefix (using "[discord]")', after: '"[discord]"'});
	});

	it("uses the same spacing in a preview and a saved prefix", () => {
		const raw = "  [Our  Chat] ";
		const saved = batches(parseSettings(null, {"in-game-prefix": raw}, true)).get(null)!;
		expect(saved[GAME_PREFIX]).toBe("[Our Chat]");
		expect(gameChatLine(raw, "Ada", "hi")).toBe("[Our Chat] Ada: hi");
		expect(exportSettings(null, saved).in_game_prefix).toBe("[Our Chat]");
	});

	it("counts ten Unicode characters including brackets, even with an emoji", () => {
		const value = "[Discord🚀]";
		expect(wireOf({field: GAME_PREFIX, owner: null, value})).toBe(value);
		expect(gameChatLine(value, "Ada", "hi")).toBe(`${value} Ada: hi`);
		expect(() => parseSettings(null, {"in-game-prefix": `${value}!`}, true)).toThrow(/10 characters/);
	});

	it.each(["line\nbreak", "[color=red]", "[gps=1,2]", "[item=", "x".repeat(11), false])(
		"rejects %j in both the dashboard and seed before writing", value => {
			expect(() => wireOf({field: GAME_PREFIX, value, owner: null})).toThrow();
			expect(() => parseSeed({version: 1, controller: {in_game_prefix: value}}, [])).toThrow();
		},
	);
});
