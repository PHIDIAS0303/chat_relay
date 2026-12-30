import {expect, it} from "vitest";
import {MessageTemplate, validateTemplate} from "../../lib/messages.js";
import {actionLine} from "../../lib/outbound.js";
import {pickerFields} from "../../lib/templates.js";

it("advertises the permitted choices and keeps legacy placeholders valid but hidden", () => {
	expect(validateTemplate("{user}", "CHAT").problem).toBe("Include {content} or {message}.");
	expect(pickerFields("RESEARCH")).toEqual(["technology_name", "technology_level", "research"]);
	expect(validateTemplate("fixed", "RESEARCH").problem)
		.toBe("Include {content}, {technology_name}, {technology_level} or {research}.");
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

it("uses the already escaped chat text once and a plain, backtick-free form in inline code", () => {
	const line = actionLine("CHAT", "Ada: *hi* [test] `ok` C:\\foo", new Set())!;
	const format = MessageTemplate.forEvent("CHAT", "{content}", "{message} | `{message}`", {});
	expect(format.renderChat("One", line.message, 0))
		.toBe("\\*hi\\* \\[test\\] \\`ok\\` C:\\\\foo | `*hi* [test] ok C:\\foo`");
});
