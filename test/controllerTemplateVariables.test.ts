import {expect} from "vitest";
import {ChatEvent} from "../index.js";
import {actionLine, researchLine, type OutboundLine} from "../lib/outbound.js";
import {encodeOverride} from "../lib/templateMode.js";
import {fromInstance} from "./controller.js";
import {CHAT, it, NOW} from "./controllerFixtures.js";

it("keeps saved overrides through restart and distinguishes missing, null and zero on the link", async ({
	start, bot,
}) => {
	const initial = await start({
		"chat_relay.message_template": "Shared [{content}]",
		"chat_relay.player_chat_template": "{message}",
		"chat_relay.template_player_kicks": encodeOverride("Removed {user} [{reason}]", true),
		"chat_relay.template_research_finished": "{technology_name} [{technology_level}]",
	});
	const {call} = await initial.restart();
	const send = async ({message, values, kind}: OutboundLine) => {
		bot.send.mockClear();
		const event = new ChatEvent("One", NOW.toISOString(), message, kind, undefined, undefined, undefined, values);
		await call(event, fromInstance(1));
		expect(bot.send).toHaveBeenCalledOnce();
		expect(bot.send.mock.calls[0][0]).toBe(CHAT);
		return bot.send.mock.calls[0][1];
	};
	const players = new Set<string>();
	expect(await send(actionLine("CHAT", "Ada: hello", players)!)).toBe("hello");
	expect(await send(actionLine("KICK", "Ada was kicked. Reason: spam", players)!))
		.toBe("Shared [Removed Ada [spam]]");
	expect(await send(actionLine("KICK", "Ada was kicked by Bob. Reason: spam.", players)!))
		.toBe("Shared [Removed Ada [spam]]");
	expect(await send(actionLine("KICK", "Ada was kicked by Bob. Reason: unspecified.", players)!))
		.toBe("Shared [Removed Ada []]");
	expect(await send(actionLine("KICK", "Ada was kicked.", players)!)).toBe("Shared [Removed Ada []]");
	expect(await send({kind: "KICK", message: "Legacy kick", values: {player: "Ada", action: "was kicked."}}))
		.toBe("Shared [Legacy kick]");
	expect(await send(researchLine("automation-2"))).toBe("Automation 2 []");
	expect(await send(researchLine("mining-productivity-4", 0))).toBe("Mining productivity [0]");
	expect(await send(researchLine("mining-productivity-4", 1006))).toBe("Mining productivity [1,006]");
	expect(await send({kind: "RESEARCH", message: "Legacy research", values: {technology: "Mining 6"}}))
		.toBe("Shared [Legacy research]");
});

it("keeps a saved legacy technology override for both generations of host", async ({start, bot}) => {
	const initial = await start({"chat_relay.template_research_finished": "Done {technology}"});
	const {call} = await initial.restart();
	const {values} = researchLine("mining-productivity-4", 6);
	bot.send.mockClear();
	for (const data of [{technology: "Mining productivity 6"}, values]) {
		await call(new ChatEvent("One", NOW.toISOString(), "original", "RESEARCH",
			undefined, undefined, undefined, data), fromInstance(1));
	}
	expect(bot.send.mock.calls.map(([, message]) => message)).toEqual([
		"Done Mining productivity 6", "Done Mining productivity 6",
	]);
});
