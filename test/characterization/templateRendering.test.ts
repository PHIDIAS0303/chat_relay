import {describe, expect, it} from "vitest";
import {MessageTemplate} from "../../lib/messages.js";
import {exampleMessage, previewCases, sampleValues} from "../../lib/samples.js";
import {encodeOverride} from "../../lib/templateMode.js";
import {eventVariables} from "../../lib/templates.js";

const layout = "[{instance_name}] {content}";

describe("partial host messages", () => {
	it("requires a player for the death action but can describe a death with no known cause", () => {
		const death = (player?: string) => MessageTemplate.forEvent("DEATH", layout, "{death_action}", {
			values: {player},
		}).render("Hub", "A player died", 0);
		expect(death()).toBe("[Hub] A player died");
		expect(death("Ada")).toBe("died");
	});

	it("keeps the original launch announcement when even the noun needs a missing count", () => {
		const format = MessageTemplate.forEvent("ROCKET", layout, "Another {rocket_noun}!", {});
		expect(format.render("Hub", "Launch detected", 0)).toBe("[Hub] Launch detected");
	});

	it("distinguishes an omitted value from a known blank and from level zero", () => {
		expect(eventVariables("KICK", {})).not.toHaveProperty("reason");
		expect(eventVariables("KICK", {reason: null}).reason).toBe("");
		expect(eventVariables("RESEARCH", {technologyLevel: null}).technology_level).toBe("");
		expect(eventVariables("RESEARCH", {technologyLevel: 0}).technology_level).toBe("0");
	});

	it("omits emphasis only around a known blank, retaining zero and the older host fallback", () => {
		const render = (technologyLevel?: number | null) => MessageTemplate.forEvent(
			"RESEARCH", layout, "Done **{technology_level}**", {values: {technologyLevel}},
		).render("Hub", "Original", 0);
		expect(render(null)).toBe("Done ");
		expect(render(0)).toBe("Done **0**");
		expect(render()).toBe("[Hub] Original");
	});

	it.each(["__", "~~", "||"])("removes %s only around a blank kick reason", mark => {
		const render = (template: string) => MessageTemplate.forEvent("KICK", layout, template, {
			values: {player: "Ada", reason: null},
		}).render("Gleba", "Original", 0);
		const blank = `${mark}{reason}${mark}`;
		expect(render(`Removed {user} ${blank}`)).toBe("Removed Ada ");
		expect(render(`${mark}{user}${mark}${blank}`)).toBe(`${mark}Ada${mark}`);
		expect(render(`${mark}Reason: {reason}${mark}`)).toBe(`${mark}Reason: ${mark}`);
	});

	it.each(["preview", "delivery"] as const)("drops empty shared styles in %s", mode => {
		const kick = (shared: string, reason?: string | null) => MessageTemplate.forEvent(
			"KICK", shared, encodeOverride("{reason}", true), {mode, values: {reason}},
		).render("Gleba", "Original", 0);
		const bold = "[{instance_name}] **{content}**";
		expect(kick(bold, null)).toBe("[Gleba] ");
		expect(kick(bold, "spam")).toBe("[Gleba] **spam**");
		expect(kick(bold)).toBe("[Gleba] **Original**");
		expect(kick("**{instance_name}**{content}**next**", null)).toBe("**Gleba****next**");
		expect(kick("||__**{content}**__||", null)).toBe("");
	});

	it("keeps the shared code span when the entire styled body is blank", () => {
		const render = (reason?: string | null) => MessageTemplate.forEvent(
			"KICK", "Result: `{content}`", encodeOverride("~~{reason}~~", true), {values: {reason}},
		).render("Hub", "Original", 0);
		expect(render(null)).toBe("Result: ` `");
		expect(render("spam")).toBe("Result: `~~spam~~`");
		expect(render()).toBe("Result: `Original`");
	});

	it("keeps zero and the original sentence distinct from an empty styled research body", () => {
		const render = (technologyLevel?: number | null) => MessageTemplate.forEvent(
			"RESEARCH", "[{instance_name}] _{content}_", encodeOverride("||__{technology_level}__||", true),
			{values: {technologyLevel}},
		).render("Gleba", "Original", 0);
		expect(render(null)).toBe("[Gleba] ");
		expect(render(0)).toBe("[Gleba] _||__0__||_");
		expect(render()).toBe("[Gleba] _Original_");
	});

	it("keeps literal separators, code and surrounding emphasis when a reason is blank", () => {
		const kick = (text: string) => MessageTemplate.forEvent("KICK", layout, text, {
			values: {player: "Ada", reason: null},
		}).render("Hub", "Original", 0);
		expect(kick("**{user}****{reason}**")).toBe("**Ada**");
		expect(kick("*{user}**{reason}*")).toBe("*Ada*");
		expect(kick("**{user}*****{reason}***")).toBe("**Ada**");
		expect(kick("**{user}**{reason}**left**")).toBe("**Ada****left**");
		expect(kick("_**{reason}**_ / ***{reason}***")).toBe(" / ");
		expect(kick("**Reason: {reason}**")).toBe("**Reason: **");
		expect(kick("\\|\\|{reason}\\|\\| `~~{reason}~~`")).toBe("\\|\\|\\|\\| `~~ ~~`");
		expect(kick("a_{reason}_b \\*{reason}\\* `**{reason}**`")).toBe("a__b \\*\\* `** **`");
	});
});

describe("saved plugin layouts", () => {
	const code = "`**{content}**`";
	it.each([
		[code, undefined, "`Found x`"],
		[layout, encodeOverride(code, true), "[Hub] `Found x`"],
		[code, encodeOverride("Report {content}", true), "`Report Found x`"],
		["**{content}**", undefined, "**Found `x`**"],
	] as const)("matches the original preview and delivery for %s with override %s", (shared, override, expected) => {
		const event = {template: "Found `x`", values: {}, override};
		const preview = MessageTemplate.forPlugin(shared, override ?? null, {values: {}, mode: "preview"});
		expect(preview.renderPlugin("Hub", event.template, 0)).toBe(expected);
		expect(MessageTemplate.renderEvent(shared, event, {instanceName: "Hub", seconds: 0})).toBe(expected);
	});
});

describe("template previews", () => {
	it("marks substitutions across both layers, leaving literal matches and the original template alone", () => {
		const body = encodeOverride("At {instance_name}: {content}", true);
		const format = MessageTemplate.forEvent("JOIN", layout, body, {mode: "preview"});
		const render = (preview: MessageTemplate) => preview.render("Hub", "Hub", 0);
		expect(render(format.markPreview("instance_name", "|"))).toBe("[|Hub|] At |Hub|: Hub");
		expect(render(format.markPreview("content", "|"))).toBe("[Hub] At Hub: |Hub|");
		expect(render(format)).toBe("[Hub] At Hub: Hub");
	});

	it("uses the dashboard's provider examples only in previews, escaping the label once", () => {
		const instance = {examples: {"server_list.name": "A_b"}};
		const render = (mode: "preview" | "delivery") => MessageTemplate.forEvent(
			"JOIN", "{server_list.name}<{missing.name}> {content}", null, {instance, mode},
		).render("Hub", "hello", 0);
		expect(render("preview")).toBe("A\\_b<> hello");
		expect(render("delivery")).toBe("<> hello");
	});

	it("shows extra cases only for fields the admin used and renders each with its own data", () => {
		function previews(kind: "KICK" | "RESEARCH", text: string) {
			return previewCases(kind, text).map(({label, example}) => {
				const format = MessageTemplate.forEvent(kind, layout, text, {
					mode: "preview", values: sampleValues(kind, undefined, example),
				});
				return [label, exampleMessage(kind, undefined, format, 0, undefined, example)];
			});
		}
		expect(previews("KICK", encodeOverride("Removed {user} for `{reason}`", true))).toEqual([
			["No reason", "[Gleba] Removed Ada for ` `"],
			["Older host", "[Gleba] **`Ada`** was kicked. Reason: Spamming · 2 online"],
		]);
		expect(previews("KICK", "{user} was kicked")).toEqual([]);
		expect(previews("KICK", "Removed {user} (**{reason}** / _{reason}_ / *{reason}*)")[0])
			.toEqual(["No reason", "Removed Ada ( /  / )"]);
		expect(previewCases("JOIN", "Welcome {user}")).toEqual([]);
		expect(previews("RESEARCH", "{technology_name} [{technology_level}]")).toEqual([
			["No level", "Automation 2 []"],
		]);
		expect(previewCases("RESEARCH")).toEqual([]);
	});

	it("rejects a sample consisting entirely of a suppressed GPS pin", () => {
		const format = MessageTemplate.forEvent("CHAT", layout, null, {mode: "preview"});
		expect(() => exampleMessage("CHAT", undefined, format, 0, "off", {
			source: {kind: "instance", id: 1, instanceName: "Hub"},
			data: {sentence: "**`Ada`**: \\[gps=1,2,nauvis\\]"},
		})).toThrow("Missing sample for CHAT");
	});
});
