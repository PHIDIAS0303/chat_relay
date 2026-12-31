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
