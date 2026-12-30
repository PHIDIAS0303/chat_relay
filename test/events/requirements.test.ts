import {expect, it, vi} from "vitest";
import type {BuiltinData} from "../../lib/events/builtin.js";
import {MessageTemplate, validateTemplate} from "../../lib/messages.js";
import {pickerFields} from "../../lib/templates.js";
import type {TemplateVariable} from "../../lib/variables/types.js";

// Exercise future requirements without publishing any new fields in the built-in catalog.
vi.mock("../../lib/events/definitions.js", async importOriginal => {
	const {definitions} = await importOriginal<typeof import("../../lib/events/definitions.js")>();
	const {sentence} = await import("../../lib/variables/format.js");
	const message: TemplateVariable<BuiltinData, "fragment"> = {
		kind: "fragment", description: "Message", missing: "original", example: "Hello",
		read: ({data}) => (data.chatText === undefined ? undefined : sentence(data.chatText)),
	};
	return {definitions: definitions.map(spec => {
		if (spec.id === "CHAT") {
			return {...spec, variables: {...spec.variables, message},
				requirement: {rule: "one-of", names: ["content", "message"]}};
		}
		if (spec.id === "RESEARCH") {
			const {technology} = spec.variables;
			return {...spec, variables: {...spec.variables, technology: {...technology, visibility: "legacy"}}};
		}
		return spec;
	})};
});

it("advertises the permitted choices and keeps legacy placeholders valid but hidden", () => {
	expect(validateTemplate("{user}", "CHAT").problem).toBe("Include {content} or {message}.");
	expect(pickerFields("RESEARCH")).toEqual(["research"]);
	expect(validateTemplate("fixed", "RESEARCH").problem).toBe("Include {content} or {research}.");
	expect(validateTemplate("{technology}", "RESEARCH").problem).toBeUndefined();
});

it("separates the processed message from the sender independently of the legacy content slot", () => {
	const line = "**`ada`**: hello";
	const render = (body: string) => MessageTemplate.forEvent("CHAT", "{content}", body, {})
		.renderChat("Nauvis", line, 0);
	expect(render("{message}")).toBe("hello");
	expect(render("{message} | {content}")).toBe(`hello | ${line}`);
	expect(render("{user} | {message} | {content}")).toBe("ada | hello | hello");
	expect(render("{content}")).toBe(line);
});
