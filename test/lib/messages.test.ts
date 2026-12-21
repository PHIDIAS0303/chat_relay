import {normalizeBold, templateClocks} from "../../lib/templateEditor.js";
import {deathLine} from "../../lib/outbound.js";
import {describe, expect, it} from "vitest";

import {
	MessageTemplate, isPlaceholder, secondsOf,
} from "../../lib/messages.js";

/** Wednesday 9 December 2026 at 08:05:03 UTC, in seconds since 1970. */
const SECONDS = Date.UTC(2026, 11, 9, 8, 5, 3) / 1000;

describe("timestamp buttons", () => {
	const body = "**[{instance_name}]**\n{content}";
	it("switches the draft clock in place while retaining the style and body", () => {
		expect(templateClocks(body).mode).toBe("off");
		expect(templateClocks(body).change("datetime")).toBe(`{datetime} - ${body}`);
		const utc = templateClocks(`{datetime:T} - ${body}`).change("utctime");
		expect(utc).toBe(`{utctime:T} - ${body}`);
		expect(templateClocks(utc).change("off")).toBe(body);
	});
	it("keeps the corresponding format from a pair of independently styled clocks", () => {
		const clocks = templateClocks(`{utc:T} UTC - {datetime:f}\n${body}`);
		expect(clocks.mode).toBeUndefined();
		expect(clocks.change("off")).toBe(body);
		expect(clocks.change("datetime")).toBe(`{datetime:f} - ${body}`);
		expect(clocks.change("utctime")).toBe(`{utctime:T} - ${body}`);
	});
	it("does not overwrite hand-positioned timestamps", () => {
		const text = `{utctime} - ${body} • {datetime:R}`;
		expect(templateClocks(text).custom).toBe(true);
		expect(templateClocks(text).change("off")).toBe(text);
	});
});

describe("MessageTemplate", () => {
	const chat = "**`Ada`**: hello";
	it.each(["", null, 123, "{user}", "{content}".padEnd(201)])(
		"inherits the saved shared template for empty or invalid player chat %j", playerChat => {
			const format = MessageTemplate.parse("Said at {datetime} {content}", {playerChat});
			expect(format.renderChat("One", chat, 0)).toBe(`Said at <t:0:t> ${chat}`);
		},
	);

	it("keeps the sender in content when the override has no user field", () => {
		const format = MessageTemplate.parse("{content}", {playerChat: "Chat | {content}"});
		expect(format.renderChat("One", chat, 0)).toBe(`Chat | ${chat}`);
		expect(format.render("One", chat, 0)).toBe(chat);
	});

	it("keeps names and body literal, including repeated fields and replacement patterns", () => {
		const format = MessageTemplate.parse("{user} {content}", {
			playerChat: "{user} {user} @ {host_name} {content}", hostName: "{user}",
		});
		expect(format.renderChat("One", "**`$&{content}`**: {host_name} $1", 0))
			.toBe("$&{content} $&{content} @ {user} {host_name} $1");
		expect(format.render("One", "notice", 0)).toBe("{user} notice");
	});

	it("uses the actual host on host events and keeps the instance visible on status changes", () => {
		const format = MessageTemplate.parse("[{host_name}] {content}");
		expect(format.hostNotice("West", "connect", 0)).toBe("[West] **HOST CONNECTED**");
		expect(format.instanceNotice("One", "starting", "running", 0))
			.toBe("[Unassigned] **INSTANCE One STARTED**");
	});

	it("keeps both player names inside a single bold death notice", () => {
		const line = deathLine("Ada", undefined, "B`ob");
		expect(MessageTemplate.parse("**{content}**").render("Demo", line.message, 0))
			.toBe("**`Ada` was killed by `Bob`. 💀**");
	});

	it("repairs only the legacy duplicated relative prefix and preserves custom placement", () => {
		const pair = "{utctime:R} UTC - {datetime:R}\r\n{content}";
		expect(MessageTemplate.parse(pair).render("Demo", "hi", 0)).toBe("00:00 UTC - <t:0:R>\nhi");
		expect(MessageTemplate.parse(`At ${pair}`).render("Demo", "hi", 0))
			.toBe("At <t:0:R> UTC - <t:0:R>\nhi");
	});

	it("removes only the generated bold prefix while preserving player text and code", () => {
		const format = MessageTemplate.parse("**{instance_name}** **{content}**");
		expect(format.render("Demo", "**`Ada`**: $& \\* {content}", 0))
			.toBe("**Demo** **`Ada`: $& \\* {content}**");
		expect(format.render("Demo", ":floppy_disk: `_autosave2.zip`", 0))
			.toBe("**Demo** **:floppy_disk: `_autosave2.zip`**");
	});

	it("preserves internal blank lines and normalizes Windows line endings in live templates", () => {
		const template = MessageTemplate.parse("{utctime} UTC - {datetime}\r\n\r\n[{instance_name}] {content}");
		expect(template.render("Dev One", "hello", 0)).toBe("00:00 UTC - <t:0:t>\n\n[Dev One] hello");
	});
	it("preserves intentional repetitions typed directly into a template", () => {
		expect(MessageTemplate.parse("{content}\n{content}").render("Dev One", "hello", 0)).toBe("hello\nhello");
	});
	it("maps saved server times to UTC and keeps relative time live", () => {
		const template = MessageTemplate.parse(
			"{datetime:T} {servertime:T} {utctime:T} {utc} {servertime:R} {content}",
		);
		expect(template.render("One", "hello", SECONDS))
			.toBe("<t:1796803503:T> 08:05:03 08:05:03 08:05 <t:1796803503:R> hello");
	});

	it.each(["t", "T", "d", "D", "f", "F", "s", "S", "R"])("recognizes both UTC spellings for style %s", style => {
		for (const clock of ["utc", "utctime"]) {
			const word = `{${clock}:${style}}`;
			expect(isPlaceholder(word)).toBe(true);
			expect(MessageTemplate.parse(`${word} {content}`).render("One", "hi", SECONDS)).not.toContain(word);
		}
	});
	it("recognizes bold placeholders copied with Markdown escapes without changing ordinary escapes", () => {
		expect(normalizeBold("\\**{instance_name}\\** {content}")).toBe("**{instance_name}** {content}");
		expect(normalizeBold("\\**hello\\**")).toBe("\\**hello\\**");
	});

	it("fills in the instance name and the line", () => {
		const template = MessageTemplate.parse("[{instance_name}] {content}");

		expect(template.render("S1", "hi", SECONDS)).toBe("[S1] hi");
		expect(template.isFallback).toBe(false);
	});

	it("leaves out what the template leaves out", () => {
		expect(MessageTemplate.parse("{content}").render("S1", "hi", SECONDS)).toBe("hi");
	});

	it.each(["[{instance_name}]", "[__instance_name__] __content__", "", null])(
		"falls back to the default for %j, which has no {content}",
		(raw) => {
			const template = MessageTemplate.parse(raw);

			expect(template.isFallback).toBe(true);
			expect(template.render("S1", "hi", SECONDS)).toBe("[S1] hi");
		},
	);

	it("does not read a line as a replacement pattern", () => {
		expect(MessageTemplate.parse("{content}").render("S1", "a $& b $1", SECONDS)).toBe("a $& b $1");
	});

	it("does not expand a placeholder that a chat line or an instance name brings", () => {
		const template = MessageTemplate.parse("[{instance_name}] {content}");

		expect(template.render("{content}", "see {instance_name} and {datetime:R}", SECONDS))
			.toBe("[{content}] see {instance_name} and {datetime:R}");
	});

	it("leaves braces around any other word alone", () => {
		expect(MessageTemplate.parse("{server} {} {content:x} {content}").render("S1", "hi", SECONDS))
			.toBe("{server} {} {content:x} hi");
	});

	it("puts the time where {datetime} is, as a Discord timestamp of the time of day", () => {
		expect(SECONDS).toBe(1796803503);
		expect(MessageTemplate.parse("{content} at {datetime}").render("S1", "hi", SECONDS))
			.toBe("hi at <t:1796803503:t>");
	});

	it.each(["t", "T", "d", "D", "f", "F", "s", "S", "R"])("writes the time in Discord's style %s", (style) => {
		expect(MessageTemplate.parse(`{datetime:${style}} {content}`).render("S1", "hi", SECONDS))
			.toBe(`<t:1796803503:${style}> hi`);
	});

	it.each([
		"{datetime:x}", "{datetime:r}", "{datetime:tt}", "{datetime:}", "{datetime:YYYY-MM-DD HH:mm:ss}",
	])("sends %s as typed, since it names no style of Discord's", (word) => {
		expect(isPlaceholder(word)).toBe(false);
		expect(MessageTemplate.parse(`${word} {content}`).render("S1", "hi", SECONDS)).toBe(`${word} hi`);
	});
});

describe("secondsOf", () => {
	it.each([
		["2026-12-09T08:05:03.000Z", SECONDS],
		["2026-12-09T08:05:03.999Z", SECONDS],
		["2026-12-09T08:05:03Z", SECONDS],
		["2026-12-09T09:05:03+01:00", SECONDS],
	])("reads %s as the second it is in", (stamp, seconds) => {
		expect(secondsOf(stamp)).toBe(seconds);
	});

	it.each([
		// The stamp of versions before: local time without a zone, which names no moment.
		"20261209 080503",
		"2026-12-09T08:05:03",
		"2026-13-45T99:99:99Z",
		"1796803503",
		"",
		1796803503,
		null,
	])("reads no moment from %j", (stamp) => {
		expect(secondsOf(stamp)).toBeNull();
	});
});

const contentOnly = MessageTemplate.parse("{content}");

describe("instanceNotice", () => {
	it("names the instance in every notice", () => {
		expect(contentOnly.instanceNotice("Dev Two", "starting", "running", SECONDS))
			.toBe("**INSTANCE Dev Two STARTED**");
		expect(contentOnly.instanceNotice("Dev Two", "starting", "stopped", SECONDS))
			.toBe("**INSTANCE Dev Two FAILED TO START**");
		expect(contentOnly.instanceNotice("Dev Two", "stopping", "stopped", SECONDS))
			.toBe("**INSTANCE Dev Two STOPPED**");
	});

	it("does not call a stop without a shutdown a crash, since a kill looks the same", () => {
		expect(contentOnly.instanceNotice("Dev Two", "running", "stopped", SECONDS))
			.toBe("**INSTANCE Dev Two STOPPED WITHOUT SHUTTING DOWN**");
	});

	it("says nothing when a host or controller restart moves an instance through unknown", () => {
		expect(contentOnly.instanceNotice("X", "running", "unknown", SECONDS)).toBeNull();
		expect(contentOnly.instanceNotice("X", "unknown", "running", SECONDS)).toBeNull();
		expect(contentOnly.instanceNotice("X", "unknown", "stopped", SECONDS)).toBeNull();
	});

	it("says nothing for a created or deleted instance", () => {
		expect(contentOnly.instanceNotice("X", undefined, "unassigned", SECONDS)).toBeNull();
		expect(contentOnly.instanceNotice("X", "stopped", "deleted", SECONDS)).toBeNull();
	});
});

describe("hostNotice", () => {
	it("reports the start and the end of a connection", () => {
		expect(contentOnly.hostNotice("h1", "connect", SECONDS)).toBe("**HOST h1 CONNECTED**");
		expect(contentOnly.hostNotice("h1", "close", SECONDS)).toBe("**HOST h1 DISCONNECTED**");
	});

	it("says nothing for a connection that drops and resumes", () => {
		expect(contentOnly.hostNotice("h1", "drop", SECONDS)).toBeNull();
		expect(contentOnly.hostNotice("h1", "resume", SECONDS)).toBeNull();
	});
});
