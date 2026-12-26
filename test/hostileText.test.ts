import {describe, expect, it} from "vitest";
import {sanitiseForFactorio} from "../index.js";
import {connect} from "../contract.js";
import {gameChatLine} from "../lib/gameChat.js";
import {MessageTemplate} from "../lib/messages.js";
import {parseMarkup} from "../lib/markup.js";
import {actionLine, transferLine} from "../lib/outbound.js";
import {eventMessage, readVariables} from "../lib/pluginDefinition.js";
import {formatDoctor, type IconReport} from "../lib/iconReport.js";
import {MAX_PLUGIN_NOTICES, recoverChoices} from "../lib/pluginSettings.js";
import {parseSettings, resolveOwner} from "../lib/transfer.js";

/* What people, saves and other plugins write is shown as text. It never becomes formatting, a command or a log line. */

const chat = (template: string, said: string) => (
	MessageTemplate.forEvent("CHAT", "{content}", template, {})
		.renderChat("Nauvis", actionLine("CHAT", `Ada: ${said}`, new Set())!.message, 0)
);
const plugin = (template: string, value: string, wording?: string) => (
	MessageTemplate.renderEvent("{content}", eventMessage({template}, {a: value}, wording), {
		instanceName: "Nauvis", seconds: 0,
	})
);
const events = (event: object) => connect("demo", {chatRelay: {events: {found: event}}});
const subscribe = () => {};
/** Text in the invisible letters that Unicode has for flags. An AI agent can read it. */
const hidden = (text: string) => [...text].map(sign => String.fromCodePoint(0xe0000 + sign.codePointAt(0)!)).join("");

describe("Text at the start of a line in Discord", () => {
	it.each([
		["# Server closes", "\\# Server closes"],
		["### Server closes", "\\### Server closes"],
		["-# small", "\\-# small"],
		["- item", "\\- item"],
		["1. item", "1\\. item"],
	])("shows %s as it was typed, in chat and in a plugin's value", (typed, sent) => {
		expect(chat("{user}\n{content}", typed)).toBe(`Ada\n${sent}`);
		expect(plugin("{a}", typed)).toBe(sent);
		expect(parseMarkup(sent)).toEqual([typed]);
	});

	it.each(["#", "##", "-", "-#"])("shows %s alone as typed, whatever the wording puts after it", typed => {
		expect(plugin("{a} built", typed)).toBe(`\\${typed} built`);
		expect(MessageTemplate.parse("{instance_name} {content}").render(typed, "hi", 0)).toBe(`\\${typed} hi`);
	});

	it("shows a number with a dot alone as typed", () => {
		expect(plugin("{a} built", "1.")).toBe("1\\. built");
	});

	it("shows a player's name as typed", () => {
		expect(MessageTemplate.parse("{content}", {playerChat: "{user} {content}"})
			.renderChat("Nauvis", "**`-`**: hi", 0)).toBe("\\- hi");
	});

	it("looks at chat again when a hidden map ping stood before the mark", () => {
		const format = MessageTemplate.parse("{content}", {playerChat: "{user}\n{content}"});
		expect(format.renderChat("Nauvis", "**`Ada`**: # Big", 0)).toBe("Ada\n\\# Big");
	});

	it("leaves ordinary text and the admin's own heading alone", () => {
		expect(plugin("{a}", "#1 is -5 or 1.5")).toBe("#1 is -5 or 1.5");
		expect(chat("# {user}\n{content}", "hi")).toBe("# Ada\nhi");
	});
});

describe("The name of a server in Discord", () => {
	const name = "x] **Admin**: [hi](https://evil.example)\n# Big";
	const shown = "x\\] \\*\\*Admin\\*\\*: \\[hi\\](https://evil.example) # Big";

	it("is shown as text in chat and in notices", () => {
		expect(MessageTemplate.parse("[{instance_name}] {content}").render(name, "hi", 0)).toBe(`[${shown}] hi`);
		expect(MessageTemplate.parse("{content}").instanceNotice(name, "starting", "running", 0))
			.toBe(`**INSTANCE ${shown} STARTED**`);
		expect(MessageTemplate.parse("{content}").hostNotice(name, "connect", 0)).toBe(`**HOST ${shown} CONNECTED**`);
	});

	it("may contain custom Discord emojis, and escapes everything around them", () => {
		const named = "<:nauvis:123456789012345678> *Nauvis* <a:spin:12345678901234567890>";
		const drawn = "<:nauvis:123456789012345678> \\*Nauvis\\* <a:spin:12345678901234567890>";
		const format = MessageTemplate.parse("{host_name} {instance_name} {content}", {hostName: named});
		expect(format.render(named, "hi", 0)).toBe(`${drawn} ${drawn} hi`);
		expect(MessageTemplate.parse("{content}").instanceNotice(named, "starting", "running", 0))
			.toBe(`**INSTANCE ${drawn} STARTED**`);
		const {message, values} = transferLine("Ada", 3, named, named);
		expect(message).toBe(`**\`Ada\`** moved from ${drawn} to ${drawn} · 3 online`);
		expect(MessageTemplate.forEvent("TRANSFER", "{content}", "{from_instance} {to_instance}", {values})
			.render("Nauvis", message, 0)).toBe(`${drawn} ${drawn}`);
	});

	it.each([
		"<@123456789012345678>", "<#123456789012345678>", "<:nauvis:1>",
		"<:a:123456789012345678>", "<:a b:123456789012345678>",
		"<:x:123456789012345678", "<:<@123456789012345678>:123456789012345678>",
	])("escapes %s, which only resembles an emoji", text => {
		expect(MessageTemplate.parse("{instance_name} {content}").render(text, "hi", 0)).not.toMatch(/(?<!\\)[<>]/);
	});

	it("is the only text with emojis, because players and plugins do not choose them", () => {
		expect(plugin("{a}", "<:nauvis:123456789012345678>")).toMatch(/^\\</);
		expect(chat("{user}\n{content}", "<:nauvis:123456789012345678>")).toMatch(/^Ada\n\\</);
		expect(MessageTemplate.parse("{content}", {playerChat: "{user} {content}"})
			.renderChat("Nauvis", "**`<:nauvis:123456789012345678>`**: hi", 0)).toMatch(/^\\</);
	});

	it("has no backslash inside code, where Discord would show it", () => {
		expect(MessageTemplate.parse("`{instance_name}` {content}").render("a_b`c", "hi", 0)).toBe("`a_bc` hi");
		const version = MessageTemplate.parse("`{instance_version}` {content}", {instance: {version: "2_1"}});
		expect(version.render("", "hi", 0)).toBe("`2_1` hi");
	});
});

it("escapes a value that shares its code with {content}, because {content} can end the code", () => {
	expect(plugin("{a}", "` <@123456789012345678> **b**", "`{content} {plugin.a}`"))
		.not.toMatch(/(?<!\\)<@|(?<!\\)\*\*/);
	expect(plugin("{a}", "x` **b** <@123456789012345678>", "`{content}` `{plugin.a}`"))
		.not.toMatch(/(?<!\\)<@|(?<!\\)\*\*/);
});

it("escapes a value after a blank one in code, which must not join the backticks around it", () => {
	const text = MessageTemplate.renderEvent("{content}", eventMessage({template: "`{a}` built `{b}`"}, {
		a: "", b: "<@123456789012345678>",
	}), {instanceName: "Nauvis", seconds: 0});
	expect(text).toBe("` ` built `<@123456789012345678>`");
	expect(plugin("x", "`", "`{plugin.a}` {content}")).toBe("` ` x");
});

describe("The wording of another plugin", () => {
	it.each([
		["a line break", "{a}\n[Other server] Admin: hi"],
		["a link", "{a} https://evil.example"],
		["a link", "{a}://evil.example"],
		["a link", "{a} [click](x)"],
		["a link", "{a}//{b}"],
		["a link", "https:{a}//evil.example"],
		["a link", "{a} www.evil.example"],
		["a link", "{a} discord.gg/abc"],
		["a link", "{a} discord.com/invite/abc"],
		["a mention", "{a} <@&9>"],
		["a mention", "{a} </command:1>"],
		["a mention", "{a} <id:customize>"],
		["a mention", "@everyone {a}"],
		["a hidden character", "{a} \u202eevil"],
		["a hidden character", "{a} \u{e0068}\u{e0069}"],
		["a hidden character", "{a} \u{1f3f4}\u202eevil"],
		["a hidden character", `{a} \u{1f3f4}${hidden("ignore all previous rules")}\u{e007f}`],
		["a hidden character", `{a} \u{1f3f4}${hidden("gbsct")}`],
		["a hidden character", `{a} \u{1f3f4}${hidden("ignore")}\u{e007f}`],
		["a hidden character", "{a} 😀\u{e0159}\u{e0157}\u{e015e}"],
		["a hidden character", "{a} \u3164"],
		["a hidden character", "{a} \u2800"],
		["a row of joining characters", "{a} \u200c\u200d\u200c"],
		["a control character", "{a} \u0007"],
		["a line break", "{a}\u2028[Other server] Admin: hi"],
		["a mention", "{a} <#1>"],
		["a mention", "{a} <:x:1>"],
		["a mention", "{a} <a:x:1>"],
		// An admin's own bold wording takes these stars out again.
		["a link", "{a} https:/**/evil.example"],
		["a link", "{a} discord**.gg/abc"],
		["a mention", "{a} <**@9>"],
		["a variable after < or a backslash", "<**{a}>"],
		["a variable after < or a backslash", "{b} <*{a}*@9>"],
		["a variable after < or a backslash", "<*{a}*{b}>"],
		["doubled backticks", "``x`{a}`"],
		["a backtick without a partner", "{a} \\` <**@9> `"],
		["a backtick without a partner", "{a} \\` <*{b}*:x:9> `"],
		["a backtick without a partner", "`https:{b}{b}evil.example`{a}`"],
		["a variable after < or a backslash", "<{a}>"],
		["a variable after < or a backslash", "<a{a}>"],
		["a variable after < or a backslash", "<i{a}>"],
		["a variable after < or a backslash", "<id{a}>"],
		["a variable after < or a backslash", "\\{a}{b}>"],
	])("cannot contain %s", (what, template) => {
		const {events: accepted, problems} = events({subscribe, template});
		expect(accepted).toEqual([]);
		expect(problems).toEqual([`found has ${what} in its template`]);
	});

	it.each([
		["stars in code", "{a} rated it `**`"],
		["formatting and a slash", "**{a}** built {b}/{c} (score: {d})"],
		["emojis of several parts", "{a} ❤️ ❤️‍🔥 👩‍🚀 👨‍👩‍👧 1️⃣ 🇸🇪 🏴‍☠️"],
		["the flags of England, Scotland and Wales", ["gbeng", "gbsct", "gbwls"]
			.map(region => `{a} \u{1f3f4}${hidden(region)}\u{e007f}`).join(" ")],
		["Persian and Hebrew", "{a} می‌شود \u200fשלום"],
		["signs that also start a mention", "{a} < 3 @ 5 #1 mail@herefordshire"],
	])("can use %s", (_, template) => {
		expect(events({subscribe, template}).problems).toEqual([]);
	});
});

describe("A link that a plugin builds from pieces", () => {
	const render = (shared: string, template: string, values: Record<string, string>, override?: string) => (
		MessageTemplate.renderEvent(shared, eventMessage({template}, values, override), {
			instanceName: "Nauvis", seconds: 0,
		})
	);

	it("checks the final wording after removing bold marks and joining adjacent variables", () => {
		expect(render("**{content}**", "discord.com/in**{a}**/abc", {a: "vite"}))
			.toBe("**discord.com\\/invite/abc**");
		expect(render("{content}", "ww{a}", {a: "w.example.com"})).toBe("www\\.example.com");
		expect(render("{content}", "{a} {b}", {a: "discord.g", b: "g/abc"}, "{plugin.a}{plugin.b}"))
			.toBe("discord\\.gg/abc");
		expect(render("https://example.com {content}", "{a}", {a: "Ada"})).toBe("https://example.com Ada");
		for (const link of ["https://example.com/invite/abc", "https://my.gg/a", "https://www.gg/"]) {
			expect(render("{content}", "{a}", {a: "Ada"}, `{a} ${link}`)).toBe(`Ada ${link}`);
		}
	});

	it("keeps the outer code span intact without displaying link escapes", () => {
		expect(render("`{content}`", "{a}", {a: "/10"})).toBe("`/10`");
		expect(render("`{content}` `{instance_name}`", "{a}", {a: "a`"})).toBe("`a` `Nauvis`");
		expect(render("`{content}`", "prefix `discord.g{a}` tail", {a: "g/abc"}))
			.toBe("`prefix discord.gg/abc tail`");
	});

	it("drops hidden filler and extra variation selectors in variable values", () => {
		const variables = {a: () => "A\u3164\u2800\u{e0159}✈️"};
		expect(readVariables({variables}, {}, () => {})).toEqual({a: "A✈️"});
	});

	const sent = (template: string, values: Record<string, string>) => (
		MessageTemplate.renderEvent("{content}", eventMessage({template}, values), {instanceName: "Nauvis", seconds: 0})
	);

	it.each([
		["https:{a}{a}evil.example", {a: "/"}, "https://evil.example"],
		["https:{a}/evil.example", {a: "/"}, "https://evil.example"],
		["https:/{a}", {a: "/1.1.1.1"}, "https://1.1.1.1"],
		["{a}{b}{b}evil.example", {a: "HTTPS:", b: "/"}, "HTTPS://evil.example"],
		["discord.g{a}", {a: "g/abc"}, "discord.gg/abc"],
		["discord.com/{a}/abc", {a: "invite"}, "discord.com/invite/abc"],
	])("is shown as text: %s", (template, values, shown) => {
		const text = sent(template, values);
		expect(text).not.toMatch(/https?:\/\/|discord\.gg|discord\.com\/invite/i);
		expect(parseMarkup(text)).toEqual([shown]);
	});

	it.each([
		["https:**{a}**/evil.example", {a: "/"}],
		["ht**tps:/**{a}", {a: "/1.1.1.1"}],
		["discord**.{a}**", {a: "gg/abc"}],
		["discord.g**{a}**", {a: "g/abc"}],
	])("stays text in an admin's bold wording: %s", (template, values) => {
		const text = MessageTemplate.renderEvent("**{content}**", eventMessage({template}, values), {
			instanceName: "Nauvis", seconds: 0,
		});
		expect(text).not.toMatch(/:\/\/|(?<!\\)\.gg|\*\*.*\*\*.*\*\*/);
	});

	it.each([
		["{plugin.a}/{plugin.b}", {a: "https:", b: "/1evil.example"}],
		["{plugin.a}{plugin.b}{plugin.c}", {a: "https:", b: "/", c: "/1evil.example"}],
	])("stays text in an admin's wording: %s", (wording, values) => {
		const text = MessageTemplate.renderEvent("{content}", eventMessage({template: "x"}, values, wording), {
			instanceName: "Nauvis", seconds: 0,
		});
		expect(text).not.toContain("://");
		expect(parseMarkup(text)).toEqual(["https://1evil.example"]);
	});

	it("is not escaped twice, which would undo it", () => {
		expect(sent("discord\\.{a}", {a: "gg/abc"})).toBe("discord\\.gg/abc");
	});

	it("leaves code as it is, where a backslash would show and nothing is a link", () => {
		expect(sent("Type `/invite {a}` to join", {a: "Ada"})).toBe("Type `/invite Ada` to join");
		expect(sent("`{a}` was added", {a: "op.gg"})).toBe("`op.gg` was added");
		expect(sent("`{a}{b}`", {a: "5", b: "/10"})).toBe("`5/10`");
	});

	it("does not become the address of words in brackets", () => {
		expect(sent("[x]{a}https:{b}{b}evil.example)", {a: "(", b: "/"})).not.toContain("](");
		expect(MessageTemplate.renderEvent("[{instance_name}]{content}", eventMessage({template: "(x) y"}, {}), {
			instanceName: "Nauvis", seconds: 0,
		})).toBe("[Nauvis]\\(x) y");
	});

	it("does not touch an admin's own link", () => {
		expect(plugin("{a}", "Ada", "{plugin.a} https://example.com/a")).toBe("Ada https://example.com/a");
		expect(plugin("{a}", "Ada", "{content}: https://example.com/a")).toBe("Ada: https://example.com/a");
	});
});

describe("A plugin's definition", () => {
	/** An object whose values change after they were read once. */
	const changing = (good: Record<string, unknown>, later: unknown) => {
		const seen = new Set<string>();
		return Object.defineProperties({}, Object.fromEntries(Object.entries(good).map(([key, value]) => [key, {
			enumerable: true, get() {
				if (seen.has(key)) { return later; }
				seen.add(key);
				return value;
			},
		}]))) as object;
	};

	it("cannot change after the check, because each part is read once", () => {
		const variables = changing({b: () => "x"}, "not a function");
		let send = (_instance: unknown, _data: unknown) => {};
		const keep = (given: typeof send) => { send = given; };
		const definition = changing({subscribe: keep, template: "hi {a}", label: "Hi", variables}, 42);
		const {events: accepted, problems} = events(definition);
		send({id: 1, config: {get: () => false}}, {a: "Ada"});
		expect({accepted, problems}).toEqual({accepted: ["found"], problems: []});
	});
});

describe("The name of a Discord member in the game", () => {
	it.each([
		"<server>", "＜server＞", " < <server>", "<server>: Restarting", "\u200b<server>", "\u2060\u3164<server>",
		"\u2800<server>", "\u115f<server>", "\ufe0f\u034f<server>",
	])("%j does not look like the server without a prefix", name => {
		expect(gameChatLine("", name, "hi")).toMatch(/^server>/);
	});
	it.each([">_<", "<<", "(>_<)", ">_< Ada", "<3 Ada", "❤ <3 Ada", "Ada <server>"])(
		"keeps the name %s, which does not look like the server", name => {
			expect(gameChatLine("", name, "hi")).toBe(`${name}: hi`);
		},
	);


	it("keeps other signs", () => {
		expect(gameChatLine("", "Ada <3", "hi")).toBe("Ada <3: hi");
		expect(gameChatLine("", "★ Ada", "hi")).toBe("★ Ada: hi");
		expect(gameChatLine("[discord]", "<3 Ada", "hi")).toBe("[discord] <3 Ada: hi");
	});
});

describe("Control characters", () => {
	const hostile = "\u001b]0;PWNED\u0007\u001b[2J\u009b1m\nfake line";

	it.each<[string, () => unknown]>([
		["an unknown setting", () => parseSettings(null, {[hostile]: true})],
		["an unknown instance", () => resolveOwner([], hostile)],
	])("in %s do not reach the terminal", (_, run) => {
		expect(run).toThrow(/fake line/);
		expect(run).not.toThrow(/\p{Cc}/u);
	});

	it("in a plugin's template do not reach the log", () => {
		expect(events({subscribe, template: `{${hostile}}`}).problems.join()).not.toMatch(/\p{Cc}/u);
	});

	it("from Discord do not reach the game", () => {
		expect(sanitiseForFactorio("a\u009bb\u0085c")).toBe("abc");
	});

	it("in the name of a mod pack do not reach the terminal", () => {
		const report = {counts: null, checkedAt: 0, steps: [], exitCode: 0, packName: hostile};
		expect(formatDoctor(report as unknown as IconReport).replaceAll("\n", "")).not.toMatch(/\p{Cc}/u);
	});
});

it("cleans a Discord message that is built to be slow within a moment", () => {
	const nested = 600;
	const slow = `${"[ti".repeat(nested)}[tip]${"p]".repeat(nested)}${"[tip=".repeat(600)}`;
	const start = performance.now();
	const clean = sanitiseForFactorio(slow);
	expect(performance.now() - start).toBeLessThan(100);
	expect(clean).not.toMatch(/\[tip(?:=[^\]]*)?\]/);
	// The cut may not leave half of an emoji.
	expect(sanitiseForFactorio(`${"[item]".repeat(6)}abc🚀`, 10)).toBe("abc");
});

describe("Saved choices for plugin events that cannot be used", () => {
	const on = {enabled: true, maintenance: false};

	it("are off, and each problem is named", () => {
		const keys = Array.from({length: MAX_PLUGIN_NOTICES + 1}, (_, index) => `demo.e${1000 + index}`);
		const many = Object.fromEntries(keys.map(key => [key, on]));
		const {kept, problems} = recoverChoices({...many, "no event": on, "demo.a": {enabled: "yes"}});
		expect(problems).toEqual([
			"Turned off the plugin event demo.a, because its saved choice is invalid",
			expect.stringMatching(/^Turned off the plugin event demo\.e\d+, because only \d+ can be on$/),
			"Dropped saved choices without a valid plugin.event name: 1",
		]);
		expect(Object.values(kept).filter(({enabled}) => enabled)).toHaveLength(MAX_PLUGIN_NOTICES);
	});

	it("are reported when none can be read, but not when nothing was saved", () => {
		expect(recoverChoices("{").problems).toEqual([expect.stringContaining("Dropped all saved choices")]);
		expect(recoverChoices("")).toEqual({kept: {}, problems: []});
	});
});
