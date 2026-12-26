import {expect, it} from "vitest";
import {MessageTemplate, validateTemplate} from "../../lib/messages.js";
import {autosaveLine, deathLine, researchLine, rocketLine} from "../../lib/outbound.js";
import {encodeOverride} from "../../lib/templateMode.js";
import {TEMPLATE_KINDS, DEFAULT_BODIES} from "../../lib/templates.js";
import {inlineCode, togglePlaceholder} from "../../lib/templateEditor.js";
import {exampleMessage, sampleValues} from "../../lib/samples.js";

it("keeps a raw filename separate from the default autosave sentence", () => {
	expect(autosaveLine("saves/_autosave2.zip")).toBe("Autosave complete · `_autosave2.zip`");
	const format = MessageTemplate.forEvent("AUTOSAVE", "[{instance_name}] {content}",
		encodeOverride("Saved {filename}", true), {values: sampleValues("AUTOSAVE")});
	expect(exampleMessage("AUTOSAVE", "One", format, 0)).toBe("[One] Saved `_autosave2.zip`");
	expect(MessageTemplate.forEvent("AUTOSAVE", "[{instance_name}] {content}", "{filename}", {})
		.render("One", "old save", 0)).toBe("[One] old save");
});

it.each(["{filename}", "`{filename}`"])("keeps %s in a single, nonempty code span", text => {
	const save = (filename: string) => MessageTemplate.forEvent("AUTOSAVE", "{content}", text, {values: {filename}})
		.render("One", "old save", 0);
	expect(save("A`\r\nB.zip")).toBe("`AB.zip`");
	expect(save("`")).toBe("` `");
});

it.each(["HOST", "INSTANCE"] as const)("keeps the %s source when the layout stops naming it", kind => {
	const body = `${DEFAULT_BODIES[kind]}!`;
	for (const wrapped of [true, false]) {
		const format = MessageTemplate.forEvent(kind, "{content}", encodeOverride(body, wrapped), {});
		if (kind === "HOST") {
			expect(format.hostNotice("West", "connect", 0)).toBe("**HOST West CONNECTED**!");
		} else {
			expect(format.instanceNotice("One", "starting", "running", 0)).toBe("**INSTANCE One STARTED**!");
		}
	}
});

it("preserves the killer's inline code in an edited death sentence and keeps {cause} plain", () => {
	const line = deathLine("Bob", "character", "A_b");
	const render = (text: string) => MessageTemplate.forEvent("DEATH", "{content}", text, {values: line.values})
		.render("One", line.message, 0);
	expect(render(`${DEFAULT_BODIES.DEATH}!`)).toBe(`${line.message}!`);
	expect(render("`{death_action}`")).toBe("`was killed by A_b`");
	expect(render("{cause}")).toBe("A\\_b");
});

it.each(TEMPLATE_KINDS)("has usable editable wording for %s", kind => {
	const text = DEFAULT_BODIES[kind];
	expect(text).toBeTruthy();
	expect(validateTemplate(text, kind).problem).toBeUndefined();
	const format = MessageTemplate.forEvent(kind, "[{instance_name}] {content}",
		encodeOverride(text, true), {values: sampleValues(kind, "One")});
	const original = MessageTemplate.parse("[{instance_name}] {content}");
	expect(exampleMessage(kind, "One", format, 0)).toBe(exampleMessage(kind, "One", original, 0));
});

it("keeps status and grammar dynamic after editing", () => {
	expect(MessageTemplate.forEvent("HOST", "{content}", "GHOST {status}", {}).hostNotice("West", "connect", 0))
		.toBe("GHOST CONNECTED");
	const format = MessageTemplate.forEvent("INSTANCE", "{content}", "Now {status}", {});
	expect(format.instanceNotice("One", "starting", "running", 0)).toBe("Now STARTED");
	expect(format.instanceNotice("One", "starting", "stopped", 0)).toBe("Now FAILED TO START");
	for (const line of [rocketLine(1), rocketLine(24), researchLine("military"), researchLine("military-3", 3)]) {
		const body = DEFAULT_BODIES[line.kind];
		expect(MessageTemplate.forEvent(line.kind, "{content}", `Event · ${body}`, {values: line.values})
			.render("One", line.message, 0)).toBe(`Event · ${line.message}`);
	}
});

it("toggles all valid spellings without deleting unrelated text or breaking a field", () => {
	const toggle = (text: string, word: string) => togglePlaceholder(text, word, 0, 0).next;
	expect(toggle("{datetime} {instance_name} {datetime:T}{content}", "{datetime}")).toBe("{instance_name} {content}");
	expect(toggle("{datetime} - [{instance_name}] {content}", "{datetime}")).toBe("[{instance_name}] {content}");
	expect(toggle("[{instance_name}] {content}", "{instance_name}")).toBe("{content}");
	expect(toggle("score_{user}_best {online}", "{user}")).toBe("score__best {online}");
	expect(toggle("_{user}_ {online}", "{user}")).toBe("{online}");
	expect(togglePlaceholder("{plugin.item} and {item}", "{item}", 0, 0, true).next).toBe("and");
	expect(toggle("{datetime:x} {utctime} {datetime}", "{datetime}")).toBe("{datetime:x} {utctime}");
	expect(toggle("{plugin.instance_name} {instance_name}", "{instance_name}")).toBe("{plugin.instance_name}");
	expect(togglePlaceholder("A B", "{user}", 1, 1).next).toBe("A {user} B");
});

it.each([
	["{utctime:T} - {content}", "{datetime}"],
	["{plugin.user} {action}", "{user}"],
])("inserts at the cursor and preserves unrelated fields in %s", (text, word) => {
	expect(togglePlaceholder(text, word, text.length, text.length).next).toBe(`${text} ${word}`);
});

it("styles whole fields and avoids broken or overlapping inline code", () => {
	const message = "{ship_name} arrived";
	const styled = "`{ship_name}` arrived";
	expect(inlineCode(message, 1, 10)).toEqual({text: styled, caret: 13});
	expect(inlineCode(styled, 13, 13)).toEqual({text: message, caret: 11});
	expect(inlineCode("https://example.org/{ship_name}", 22, 22)?.text).toBe("https://example.org/`{ship_name}`");
	expect(inlineCode("\\{ship_name}", 5, 5)).toBeNull();
	expect(inlineCode("Ship ", 5, 5)).toEqual({text: "Ship ``", caret: 6});
	expect(inlineCode("**{user}**", 3, 3)?.text).toBe("**`{user}`**");
	expect(inlineCode(styled, 3, styled.length)).toBeNull();
	expect(inlineCode("a\nb", 0, 3)).toBeNull();
	expect(inlineCode("`abc", 2, 2)).toBeNull();
});

it.each([["```code```", 3, 7], ["code\\", 0, 5]] as const)(
	"leaves delimiters intact when inline code cannot wrap %s", (text, start, end) => {
		expect(inlineCode(text, start, end)).toBeNull();
	},
);
