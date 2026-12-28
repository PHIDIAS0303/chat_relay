import {describe, expect, it} from "vitest";
import {DEFAULT_TEMPLATE, MAX_TEMPLATE_LENGTH} from "../../index.js";
import {MessageTemplate} from "../../lib/messages.js";
import {parseMarkup} from "../../lib/markup.js";
import {exampleMessage, testEvents} from "../../lib/samples.js";
import {analyzeTemplate, insertPlaceholder, styleContent, styleText, templateClocks} from "../../lib/templateEditor.js";

describe("Notification formatting", () => {
	const details = "{instance_version} {instance_port} {instance_whitelist} {instance_modpack}";
	it("recognizes instance fields and expands metadata only once", () => {
		const text = `${details} {content}`;
		expect(analyzeTemplate(text).unknown).toEqual([]);
		const format = MessageTemplate.parse(text, {
			instance: {version: "2.0.77", port: 34200, whitelist: true, modPack: "Vanilla *Plus* {content}"},
		});
		expect(format.render("One", "{instance_port}", 0))
			.toBe("2.0.77 34200 Whitelist Only Vanilla \\*Plus\\* {content} {instance_port}");
		expect(format.hostNotice("East", "connect", 0)).toBe("Unknown Unknown Unknown Unknown **HOST East CONNECTED**");
	});

	it("distinguishes a disabled whitelist from missing details and leaves custom fields alone", () => {
		const text = `${details} {instance_custom} {content}`;
		expect(analyzeTemplate(text).unknown).toEqual(["{instance_custom}"]);
		const format = MessageTemplate.parse(text, {instance: {whitelist: false}});
		expect(format.render("One", "hello", 0)).toBe("Unknown Unknown Open Unknown {instance_custom} hello");
	});

	it.each(testEvents)("previews italic content for $value without exposing markup", ({value}) => {
		const template = MessageTemplate.parse(styleContent("{content}", "_"));
		const text = exampleMessage(value, undefined, template, 0);
		expect(parseMarkup(text)).toMatchObject([{style: "italic"}]);
	});

	it.each(testEvents)("keeps the original $value formatting inside underlined italics", ({value}) => {
		const plain = exampleMessage(value, undefined, MessageTemplate.parse("{content}"), 0);
		const styled = MessageTemplate.parse(styleContent("__{content}__", "_"));
		expect(parseMarkup(exampleMessage(value, undefined, styled, 0))).toEqual([
			{style: "underline", children: [{style: "italic", children: parseMarkup(plain)}]},
		]);
	});

	it.each(["test_{content}_ok", "__{content}__", "a{content}b"])(
		"preserves surrounding text and underline in %s", source => {
			const italic = styleContent(source, "_");
			expect(italic).toBe(source.replace("{content}", "*{content}*"));
			expect(styleContent(italic, "_")).toBe(source);
			const bold = styleContent(source, "**");
			expect(bold).toBe(source.replace("{content}", "**{content}**"));
			expect(styleContent(bold, "_")).toBe(italic);
			expect(styleContent(italic, "**")).toBe(bold);
		},
	);

	it("keeps the shared prefix while switching and removing a style", () => {
		const shared = "{datetime} [{instance_name}] {content}";
		const bold = styleContent(shared, "**");
		expect(bold).toBe("{datetime} [{instance_name}] **{content}**");
		const italic = styleContent(bold, "_");
		expect(italic).toBe("{datetime} [{instance_name}] _{content}_");
		expect(styleContent(italic, "_")).toBe(shared);
	});
});

describe("Inserting a timestamp in the editor", () => {
	const base = "[**{instance_name}**] {content}";
	it.each(["{datetime}", "{utctime}", "{datetime:R}", "{utc:T}"])("prefixes %s", word => {
		expect(insertPlaceholder(base, word, base.length, base.length)).toEqual({
			next: `${word} - ${base}`, caret: word.length + 3,
		});
	});
	it("switches formats without stacking leading timestamps", () => {
		expect(insertPlaceholder(`{datetime:S} - ${base}`, "{utctime:T}", 0, 0).next).toBe(`{utctime:T} - ${base}`);
	});
	it("keeps explicit replacements and cursor insertion", () => {
		expect(insertPlaceholder("At TIME {content}", "{utctime}", 3, 7).next).toBe("At {utctime} {content}");
		expect(insertPlaceholder("[] {content}", "{instance_name}", 1, 1).next).toBe("[{instance_name}] {content}");
	});
	it("fills an empty template with the default", () => {
		expect(insertPlaceholder("", "{datetime}", 0, 0).next).toBe("{datetime} - [{instance_name}] {content}");
	});
	it("does not repeat the autosave or break the prefix when clicking all four buttons", () => {
		let state = {next: base, caret: 0};
		for (const word of ["{datetime}", "{content}", "{instance_name}", "{utctime}"]) {
			state = insertPlaceholder(state.next, word, state.caret, state.caret);
		}
		expect(state.next).toBe(`{utctime} - ${base}`);
		expect(exampleMessage("AUTOSAVE", "Dev One", MessageTemplate.parse(state.next), 0))
			.toBe("00:00 - [**Dev One**] Autosave complete · `_autosave2.zip`");
	});
	it("edits either style in a saved two-line clock pair independently", () => {
		const pair = `{utctime} UTC - {datetime}\n${base}`;
		const utc = insertPlaceholder(pair, "{utctime:T}", 0, 0);
		const local = insertPlaceholder(utc.next, "{datetime:R}", 0, 0);
		expect(local.next).toBe(`{utctime:T} UTC - {datetime:R}\n${base}`);
		expect(exampleMessage("AUTOSAVE", "Dev One", MessageTemplate.parse(local.next), 0))
			.toBe("00:00:00 UTC - <t:0:R>\n[**Dev One**] Autosave complete · `_autosave2.zip`");
	});
	it("preserves a custom clock location", () => {
		expect(insertPlaceholder("At {datetime} {content}", "{datetime:S}", 0, 0).next)
			.toBe("At {datetime:S} {content}");
		const custom = "{utctime} - {datetime} [{instance_name}] {content}";
		expect(templateClocks(custom).change("datetime")).toBe(custom);
		expect(insertPlaceholder(custom, "{datetime:T}", 0, 0).next)
			.toBe("{utctime} - {datetime:T} [{instance_name}] {content}");
	});
	it.each([
		["{datetime}{instance_name}", 10, "{datetime} {content} {instance_name}"],
		["{instance_name}", 4, "{instance_name} {content}"],
		["Map:online", 4, "Map: {content} online"],
		["****", 2, "**{content}**"],
		["\n[]", 2, "\n[{content}]"],
		["{instance_name}\n", 16, "{instance_name}\n{content}"],
	] as const)("adds spacing around a field in %s without breaking markup", (text, caret, expected) => {
		expect(insertPlaceholder(text, "{content}", caret, caret).next).toBe(expected);
	});
});

describe("Template analysis", () => {
	it("normalizes legacy clocks and identifies unknown and repeated fields without changing them", () => {
		const draft = analyzeTemplate("{servertime:T} - {content}\r\n{unknown} {content} {datetime:x} {unknown}");
		expect(draft.text).toBe("{utctime:T} - {content}\n{unknown} {content} {datetime:x} {unknown}");
		expect(draft.repeated).toEqual(["{content}"]);
		expect(draft.unknown).toEqual(["{unknown}", "{datetime:x}"]);
		expect(draft.clocks.mode).toBe("utctime");
		expect(draft.effective).toBe(draft.text);
	});

	it("distinguishes resets from invalid edits and enforces the limit", () => {
		expect(analyzeTemplate("")).toMatchObject({effective: DEFAULT_TEMPLATE, problem: undefined});
		expect(analyzeTemplate("{instance_name}").problem).toMatch(/\{content\}/);
		const limit = "{content}".padEnd(MAX_TEMPLATE_LENGTH, "x");
		expect(analyzeTemplate(limit).problem).toBeUndefined();
		expect(analyzeTemplate(`${limit}x`).problem).toMatch(/200 characters/);
	});

	it.each(["datetime", "utctime", "utc"])("removes the saved %s:R prefix cleanly", clock => {
		expect(templateClocks(`{${clock}:R} - ${DEFAULT_TEMPLATE}`).change("off")).toBe(DEFAULT_TEMPLATE);
	});

	it("keeps UTC seconds when clicking a relative format in a saved pair", () => {
		const text = "{utctime:T} UTC - {datetime:t}\n{content}";
		expect(insertPlaceholder(text, "{utctime:R}", 0, 0).next)
			.toBe("{utctime:T} UTC - {datetime:R}\n{content}");
	});
});

describe("styling a message or a selection", () => {
	it.each([
		["Welcome {user}", "**", "**Welcome {user}**"],
		["**{user}** joined as **{online}**", "**", "**{user} joined as {online}**"],
		["Welcome **{user}**!", "**", "**Welcome {user}!**"],
		["***a** b*", "**", "***a b***"],
		["**a****b** c", "**", "**ab c**"],
		["`**` {user}", "**", "**`**` {user}**"],
		["5 * {count} * 2", "**", "**5 * {count} * 2**"],
		["{user}\n{online}", "**", "**{user}\n{online}**"],
		["\\*{user}\\*", "_", "_\\*{user}\\*_"],
		["Welcome {user}", "_", "_Welcome {user}_"],
		["_{user}_ and _{online}_", "_", "_{user} and {online}_"],
		["__{user}__", "_", "*__{user}__*"],
		["**{user}**", "_", "_**{user}**_"],
		[" {user} ", "_", " _{user}_ "],
		["5 * {count} * 2", "_", "_5 * {count} * 2_"],
		["* {user} joined", "_", "_* {user} joined_"],
		["{user} _ {online}", "_", "*{user} _ {online}*"],
		["https://x.y/_a_ {user}", "_", "*https://x.y/_a_ {user}*"],
		["{user} see https://x.y/map", "**", "**{user} see https://x.y/map**"],
		["{user} see https://x.y/map", "_", "_{user} see https://x.y/map_"],
	] as const)("%j with %s becomes %j and comes back off as one span", (source, mark, styled) => {
		expect(styleText(source, mark)?.text).toBe(styled);
		const plain = styleText(styled, mark)!.text;
		expect(plain).not.toBe(styled);
		expect(styleText(plain, mark)?.text).toBe(styled);
		// Only marks change. Nothing an admin typed is lost.
		const words = (text: string) => text.replace(/[*_]/g, "");
		expect(words(styled)).toBe(words(source));
	});

	it.each([
		["**{user}** hi", "{user}", "**", "{user} hi"],
		["**Hello {user}**", "Hello", "**", "Hello {user}"],
		["**A** B {user}", "A** B", "**", "**A B** {user}"],
		["**A** B {user}", "**A** B", "**", "**A B** {user}"],
		["_**{user}**_ hi", "_**{user}**_", "**", "_{user}_ hi"],
		["***{user}***", "{user}", "_", "**{user}**"],
		["snake_case {user}", "_case", "_", "snake*_case* {user}"],
		["a {user}", "{user}", "_", "a _{user}_"],
		// A literal mark before a styled part is not its opening mark.
		["5*3 ***{count}***", "{count}", "_", "5*3 **{count}**"],
		["*note ***{user}***", "{user}", "_", "*note **{user}**"],
		["_c _{user}_", "{user}", "_", "_c {user}"],
		["2**3 **{count}**", "{count}", "**", "2**3 {count}"],
		// A double-click selects a variable without its braces.
		["{user} is here", "user", "**", "**{user}** is here"],
		["`{user}` is here", "{user}", "**", "**`{user}`** is here"],
		["**https://x.y/map** {user}", "https://x.y/map", "**", "https://x.y/map {user}"],
	] as const)("%j with %j selected and %s becomes %j", (source, selected, mark, next) => {
		const start = source.indexOf(selected);
		const result = styleText(source, mark, start, start + selected.length)!;
		expect(result.text).toBe(next);
		expect(result.caret).toBeLessThanOrEqual(next.length);
	});

	it.each([
		["*** {user} joined ***", "**"], ["a ** {user}", "**"], ["* {user}", "**"], ["snake_case * {user}", "_"],
	] as const)("refuses %j with %s instead of dropping a literal mark", (source, mark) => {
		expect(styleText(source, mark)).toBeNull();
	});

	it("leaves blank text alone", () => {
		expect(styleText("  ", "**")?.text).toBe("  ");
	});
});
