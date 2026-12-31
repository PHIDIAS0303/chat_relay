import {expect, it, vi} from "vitest";
import {mapNotices, plugin} from "../../index.js";
import {MessageTemplate} from "../../lib/messages.js";
import {exampleMessage, previewEvents, sampleValues, testEvents} from "../../lib/samples.js";
import {encodeOverride} from "../../lib/templateMode.js";
import {
	DEFAULT_BODIES, editableBody, eventVariables, TEMPLATE_KINDS, TEMPLATES,
} from "../../lib/templates.js";
import {exportSettings, parseSettings} from "../../lib/transfer.js";
import {fakeClock, instance, OTHER, setup, settle} from "../relay/setup.js";
import baseline from "./events-721e0bb.json" with {type: "json"};
import {expectedEvents} from "./expectedEvents.js";
import sends from "./sends-721e0bb.json" with {type: "json"};

fakeClock();

// Recorded on 721e0bb. Changes here need an explicit compatibility decision.
const shared = "[{instance_name}] {content}";

it("preserves settings order, test eligibility and all built-in previews", () => {
	const fields = Object.keys(plugin.controllerConfigFields!);
	const defaults = Object.entries(exportSettings(null, {}));
	expect(fields).toHaveLength(59);
	expect(defaults).toHaveLength(52);
	expect(TEMPLATE_KINDS).toHaveLength(13);

	const events = TEMPLATE_KINDS.map(kind => {
		const {field, placeholders} = TEMPLATES[kind];
		const values = sampleValues(kind);
		const body = DEFAULT_BODIES[kind];
		const edited = encodeOverride(`Edited ${body}`, true);
		const render = (override: string | null, layout = shared, oldHost = false) => exampleMessage(
			kind, undefined,
			MessageTemplate.forEvent(kind, layout, override, {values: oldHost ? undefined : values}), 0,
		);
		const key = field.slice("chat_relay.".length);
		for (const value of [body, edited]) {
			const exported = exportSettings(null, {[field]: value})[key];
			expect(parseSettings(null, {[key]: exported})).toEqual([{owner: null, field, value}]);
		}
		return {
			kind, field, placeholders, examples: eventVariables(kind, values), body,
			unnamed: editableBody(kind, "{content}"), inherited: render(null), edited: render(edited),
			standalone: render(body), noSource: render(edited, "{content}"), oldHost: render(edited, shared, true),
		};
	});
	expect({fields, defaults, previewEvents, testEvents, events}).toEqual({...baseline, events: expectedEvents});
});

it("records relay sends independently of preview samples, including both halves of moves", async () => {
	const a = instance(1, "A_one");
	const b = instance(2, "B_two");
	const {relay, bot, world} = setup([a, b], {
		notices: mapNotices(() => true),
		templates: {
			CHAT: "{user} > {content}", JOIN: "{user} {online}", LEAVE: "left {user}", KICK: "{action}",
			DEATH: "{death_action} / `{death_action}` / {cause}", ACHIEVEMENT: "{user}: {achievement}",
			AUTOSAVE: "Save {filename}", ROCKET: "{count} {rocket_noun}", RESEARCH: "{technology}",
			HOST: "**HOST {status}**", INSTANCE: "**INSTANCE {status}**",
			TRANSFER: "{user} {from_instance} -> {to_instance}", RECONNECT: "{user} back {online}",
		},
	});
	const send = vi.spyOn(bot, "send");
	const values = {player: "B_ob", online: 0};
	await relay.chat(a, 0, "**`B_ob`**: {user} $&");
	relay.instanceStatusChanged(a, "starting", "running");
	await settle();
	await relay.chat(a, 0, "joined", "JOIN", undefined, undefined, values);
	relay.hostEvent("Host_A", "connect");
	await settle();
	await relay.chat(a, 0, "left", "LEAVE", undefined, undefined, values);
	await relay.chat(a, 0, "saved", "AUTOSAVE", undefined, undefined, {filename: "save_`1.zip"});
	await relay.chat(a, 0, "old kick sentence", "KICK");
	await relay.chat(a, 0, "died", "DEATH", undefined, undefined, {...values, cause: "A_da", killedByPlayer: true});
	await relay.chat(a, 0, "won", "ACHIEVEMENT", undefined, undefined, {...values, achievement: "Track_*"});
	await relay.chat(a, 0, "launch", "ROCKET", undefined, undefined, {count: 1000});
	await relay.chat(a, 0, "tech", "RESEARCH", {researchIcon: "png"}, undefined, {technology: "Mining 6"});

	const leave = relay.presence.snapshot({kind: "LEAVE", instance: a, seconds: 0, message: "left", values});
	for (const game of [b, a]) {
		const join = relay.presence.snapshot({
			kind: "JOIN", instance: game, seconds: 1, message: "joined", values: {...values, online: 2},
		});
		await relay.presence.deliver(leave, join);
	}
	world.config = {...world.config, defaultChannel: OTHER, toDiscord: false};
	relay.channelsChanged();
	await relay.presence.deliver(leave);
	await relay.chat(a, 0, "disabled");
	expect(bot.sent).toHaveLength(13);
	const requests = send.mock.calls.map(([channel, message, card]) => ({channel, message, card}));
	expect(requests).toEqual(sends);
});
