import {Check as matches} from "@sinclair/typebox/value";
import {describe, expect, it, vi} from "vitest";
import {ChatEvent, plugin, TestNotificationRequest} from "../../index.js";
import {MessageTemplate} from "../../lib/messages.js";
import {
	achievementLine, actionLine, deathLine, researchLine, rocketLine, type OutboundLine,
} from "../../lib/outbound.js";
import {eventVariables, pickerFields, TEMPLATE_KINDS, TEMPLATES} from "../../lib/templates.js";
import {exampleMessage, sampleValues} from "../../lib/samples.js";
import {CONTROLLER_FIELDS, messageSetting} from "../../lib/settings.js";
import {exportSettings, parseSeed} from "../../lib/transfer.js";
import {analyzeTemplate} from "../../lib/templateEditor.js";
import {sendTestNotification} from "../../lib/testNotification.js";
import {chatRoute, testBot} from "./testBot.js";

const shared = "[{instance_name}] {content}";
const said = "**`Ada`** joined the game · 5 online";
const values = {player: "Ada", online: 5};
const joined = (template: string | null, known?: typeof values | {player: string}, base = shared) => (
	MessageTemplate.forEvent("JOIN", base, template, {values: known}).render("Dev One", said, 0)
);

describe("event variables", () => {
	it.each([
		["CHAT", "{message}", "Copper is running low 📍 Nauvis (-23.5, 18)"],
		["KICK", "{user} · {reason}", "Ada · Spamming"],
		["RESEARCH", "{technology_name} · {technology_level}", "Mining productivity · 6"],
	] as const)("uses the %s fields in the editor, saved settings and preview", (kind, text, expected) => {
		expect(analyzeTemplate(text, kind)).toMatchObject({problem: undefined, unknown: []});
		const {field} = TEMPLATES[kind];
		const defaults = Object.fromEntries(CONTROLLER_FIELDS.map(key => (
			[key, plugin.controllerConfigFields![key].initialValue ?? null]
		)));
		const saved = exportSettings(null, {...defaults, [field]: text});
		expect(parseSeed({version: 1, controller: saved}, [])).toContainEqual({owner: null, field, value: text});
		const format = MessageTemplate.forEvent(kind, shared, text, {values: sampleValues(kind)});
		expect(exampleMessage(kind, undefined, format, 0)).toBe(expected);
	});

	it("keeps chat text distinct from the complete line and rejects sender-only templates", () => {
		const line = "**`Ada`**: hi";
		const chat = (text: string) => MessageTemplate.forEvent("CHAT", shared, text, {});
		expect(chat("{message} | {content}").renderChat("One", line, 0)).toBe(`hi | ${line}`);
		expect(chat("{user} {message} | {content}").renderChat("One", line, 0)).toBe("Ada hi | hi");
		expect(chat("{message}").renderChat("One", "legacy", 0)).toBe("[One] legacy");
		expect(analyzeTemplate("{user}", "CHAT").problem).toBeDefined();
		expect(analyzeTemplate("{message}").problem).toBeDefined();
	});

	it("takes just the kick reason, escapes it once and leaves a known absence blank", () => {
		const kick = (action: string) => {
			const line = actionLine("KICK", `Ada ${action}`, new Set())!;
			return MessageTemplate.forEvent("KICK", shared, "{reason}", {values: line.values})
				.render("One", line.message, 0);
		};
		expect(kick("was kicked by Bob. Reason: *spam* {user}")).toBe("\\*spam\\* {user}");
		expect(kick("was kicked by Bob.")).toBe("");
		expect(kick("was kicked. Reason: ")).toBe("");
	});

	it.each(["JOIN", "LEAVE", "KICK"])("reports the player and count of %s beside the sentence", kind => {
		const line = actionLine(kind, "Ada did something", new Set(["Bob", "Ada"]));
		expect(line).toMatchObject({values: {player: "Ada", online: kind === "JOIN" ? 2 : 1}});
		expect(actionLine("CHAT", "Ada: hi", new Set())).not.toHaveProperty("values");
	});

	it("fills the player and count, repeats included, and escapes the name once", () => {
		expect(joined("**{user}** joined {instance_name} · {online} online", values))
			.toBe("**Ada** joined Dev One · 5 online");
		expect(joined("{user} {user} {content}", {player: "A_{online}*$&", online: 5}))
			.toBe(`A\\_{online}\\*$& A\\_{online}\\*$& ${said}`);
		expect(joined("{user} is alone: {online}", {player: "Ada", online: 0})).toBe("Ada is alone: 0");
	});

	it("writes the name as it is inside a code span, where Discord shows a backslash", () => {
		const name = {player: "A_b", online: 5};
		expect(joined("`{user}` arrived", name)).toBe("`A_b` arrived");
		expect(joined("`{user} joined` {user}", name)).toBe("`A_b joined` A\\_b");
		expect(joined("a ` b {user}", name)).toBe("a ` b A\\_b");
		const chat = MessageTemplate.forEvent("CHAT", shared, "`{user}`: {content}", {});
		expect(chat.renderChat("Dev One", "**`A_b`**: hi", 0)).toBe("`A_b`: hi");
	});

	it("treats an empty name as missing, so the event is not lost", () => {
		expect(joined("{user}", {player: "", online: 5})).toBe(`[Dev One] ${said}`);
	});

	it("uses the shared template when the host did not report a variable the template needs", () => {
		const fallback = `[Dev One] ${said}`;
		expect(joined("Welcome {user}!")).toBe(fallback);
		expect(joined("{user} | {content}")).toBe(fallback);
		expect(joined("{user} · {online}", {player: "Ada"})).toBe(fallback);
		// A template without them still applies to an older host.
		expect(joined("Arrivals | {content}")).toBe(`Arrivals | ${said}`);
	});

	it("leaves the variables as typed in the shared template and in other events", () => {
		expect(joined(null, values, "{user} {online} {content}")).toBe(`{user} {online} ${said}`);
		const death = MessageTemplate.forEvent("DEATH", shared, "{user} {online} {content}", {values});
		expect(death.render("Dev One", "died", 0)).toBe("Ada {online} died");
		const chat = MessageTemplate.forEvent("CHAT", shared, "{user} {online} > {content}", {values});
		expect(chat.renderChat("Dev One", "**`Bob`**: hi", 0)).toBe("Bob {online} > hi");
	});

	it("accepts a template without {content} only when it has one of the event's own variables", () => {
		const problem = (event: string, text: string) => messageSetting(`chat_relay.${event}`, text)?.problem;
		expect(problem("template_player_joins", "Welcome {user}!")).toBeUndefined();
		expect(problem("template_player_kicks", "{online} left")).toBeUndefined();
		expect(problem("template_player_joins", "Welcome!")).toBe("Include {content}, {user}, {online} or {action}.");
		expect(problem("template_player_deaths", "{online} died")).toMatch(/\{content\}/);
		expect(problem("player_chat_template", "{user}")).toMatch(/\{content\}/);
		expect(problem("message_template", "{user}")).toMatch(/\{content\}/);
	});

	it("keeps a template without {content} through a seed export and import", () => {
		const field = "chat_relay.template_player_joins";
		const value = "Welcome {user}!";
		const saved = exportSettings(null, {[field]: value}).template_player_joins;
		expect(saved).toBe(value);
		expect(parseSeed({version: 1, controller: {template_player_joins: saved}}, []))
			.toEqual([{owner: null, field, value}]);
	});

	it("offers the variables in the editor of these events only", () => {
		expect(analyzeTemplate("{user} {online}", "JOIN")).toMatchObject({problem: undefined, unknown: []});
		expect(analyzeTemplate("{user}", "JOIN").fields.slice(0, 4))
			.toEqual(["{user}", "{online}", "{action}", "{content}"]);
		expect(analyzeTemplate("{online} {content}", "CHAT").unknown).toEqual(["{online}"]);
		expect(analyzeTemplate("{online} {content}").unknown).toEqual(["{online}"]);
	});

	it("carries the values across the link and still reads an event without them", () => {
		const event = new ChatEvent("Dev", "2026-12-22T00:00:00.000Z", said, "JOIN",
			undefined, undefined, undefined, values);
		const wire = JSON.parse(JSON.stringify(event));
		expect(matches(ChatEvent.jsonSchema, wire)).toBe(true);
		expect(ChatEvent.fromJSON(wire)).toEqual(event);
		const {values: _, ...old} = wire;
		expect(matches(ChatEvent.jsonSchema, old)).toBe(true);
		expect(ChatEvent.fromJSON(old).values).toBeUndefined();
		// A later host may report more than this controller knows.
		expect(matches(ChatEvent.jsonSchema, {...wire, values: {...values, cause: "biter"}})).toBe(true);
		expect(matches(ChatEvent.jsonSchema, {...wire, values: {technology: "Automation", level: 6}})).toBe(true);
	});

	it("tests exactly what the preview shows, for a custom and for the shared template", async () => {
		const chat = "333333333333333333";
		const server = "222222222222222222";
		const send = async (template: string, custom?: boolean) => {
			const bot = testBot(server);
			const request = TestNotificationRequest.fromJSON(JSON.parse(JSON.stringify(
				new TestNotificationRequest("JOIN", 1, chat, null, server, template, false, custom),
			)));
			await sendTestNotification(bot, request, "Dev One", chatRoute(chat, server), vi.fn());
			return bot.send.mock.calls[0][1];
		};
		const preview = (base: string, own: string | null) => exampleMessage("JOIN", "Dev One",
			MessageTemplate.forEvent("JOIN", base, own, {values: sampleValues("JOIN")}), 0);
		expect(await send("Welcome {user}! ({online})", true)).toBe("Welcome Ada! (3) -test");
		expect(preview(shared, "Welcome {user}! ({online})")).toBe("Welcome Ada! (3)");
		expect(await send("{user} {content}")).toBe(`${preview("{user} {content}", null)} -test`);
		await expect(send("Welcome!", true)).rejects.toThrow("Include {content}, {user}, {online} or {action}.");
	});
});

describe("the variables of deaths, achievements, rockets and research", () => {
	const post = (line: OutboundLine, template: string) => (
		MessageTemplate.forEvent(line.kind, shared, template, {values: line.values}).render("Dev One", line.message, 0)
	);

	it.each([
		deathLine("Ada", "big-biter"),
		achievementLine("Ada", {title: "Getting on track"}),
		rocketLine(5),
		researchLine("mining-productivity-4", 6),
	])("preserves $kind template values from instance to controller", (line: OutboundLine) => {
		const event = new ChatEvent("Dev", "2026-12-22T00:00:00.000Z", line.message, line.kind,
			line.achievement, line.technology, undefined, line.values);
		const wire = JSON.parse(JSON.stringify(event));
		expect(matches(ChatEvent.jsonSchema, wire)).toBe(true);
		expect(line.values).toBeDefined();
		expect(ChatEvent.fromJSON(wire).values).toEqual(line.values);
	});

	it("rejects a rocket count sent as text", () => {
		const event = {
			instance_name: "Dev", datetime: "2026-12-22T00:00:00.000Z", kind: "ROCKET", message: "5 rockets launched",
		};
		expect(matches(ChatEvent.jsonSchema, {...event, values: {count: 5}})).toBe(true);
		expect(matches(ChatEvent.jsonSchema, {...event, values: {count: "5"}})).toBe(false);
	});

	it("reads like the normal sentence", () => {
		expect(post(deathLine("Ada", "big-biter"), "{user} lost to {cause}")).toBe("Ada lost to a big biter");
		expect(post(deathLine("Ada", "iron_golem"), "{user} lost to {cause}")).toBe("Ada lost to an iron golem");
		expect(post(deathLine("Ada", "character", "A_b"), "{user} lost to {cause}")).toBe("Ada lost to A\\_b");
		expect(post(rocketLine(1000), "Launch {count}")).toBe("Launch 1,000");
		expect(post(achievementLine("Ada", {title: "Rail *world*"}), "{user}: {achievement}"))
			.toBe("Ada: Rail \\*world\\*");
	});

	it("uses one template for research with and without levels", () => {
		expect(post(researchLine("automation"), "{technology} is done")).toBe("Automation is done");
		expect(post(researchLine("mining-productivity-4", 1006), "{technology} is done"))
			.toBe("Mining productivity 1,006 is done");
		// A draft from a local build that had {level}: the editor names it, and the relay posts it as typed.
		expect(analyzeTemplate("{technology}, level {level}", "RESEARCH").unknown).toEqual(["{level}"]);
		expect(post(researchLine("mining-productivity-4", 6), "{technology}, level {level}"))
			.toBe("Mining productivity 6, level {level}");
		expect(analyzeTemplate("Level {level}", "RESEARCH").problem)
			.toBe("Include {content}, {technology_name}, {technology_level} or {research}.");
	});

	it("separates the research name and completed level without inventing missing levels", () => {
		const pair = "{technology_name} · {technology_level}";
		expect(post(researchLine("mining-productivity-4", 1006), pair)).toBe("Mining productivity · 1,006");
		const single = researchLine("automation-2");
		expect(post(single, "{technology_name}")).toBe("Automation 2");
		expect(post(single, pair)).toBe("Automation 2 · ");
		expect(post(researchLine("mining-productivity-4", 0), pair)).toBe("Mining productivity · 0");
		expect(post({kind: "RESEARCH", message: "Old notice", values: {technology: "Old 2"}}, pair))
			.toBe("[Dev One] Old notice");
	});

	it("keeps the original sentence when the game gives no usable value", () => {
		for (const cause of [undefined, "", " ", "-", "\n"]) {
			const line = deathLine("Ada", cause);
			expect(post(line, "{user} lost to {cause}")).toBe("[Dev One] **`Ada`** died. 💀");
		}
		const untitled = achievementLine("Ada", {title: ""});
		expect(post(untitled, "{user}: {achievement}")).toBe(`[Dev One] ${untitled.message}`);
	});

	it("cleans a player name the way the sentence does", () => {
		for (const line of [deathLine("A`d\na"), achievementLine("A`d\na", {title: "First"})]) {
			expect(line.values?.player).toBe("Ada");
		}
		expect(deathLine("Ada", undefined, "B`o\nb").values?.cause).toBe("Bob");
	});
});

describe("the list of variables", () => {
	it.each(TEMPLATE_KINDS.filter(kind => kind !== "CHAT"))("appears in the description of the %s setting", kind => {
		const {field} = TEMPLATES[kind];
		const {description} = plugin.controllerConfigFields![field];
		for (const name of ["content", ...pickerFields(kind)]) { expect(description).toContain(`{${name}}`); }
	});

	it.each(TEMPLATE_KINDS.filter(kind => kind !== "CHAT"))("has a sample of every variable of %s", kind => {
		expect(Object.keys(eventVariables(kind, sampleValues(kind)))).toEqual([...TEMPLATES[kind].placeholders]);
	});
});
