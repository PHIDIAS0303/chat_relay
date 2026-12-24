import {DiscordAPIError} from "discord.js";
import {expect, it, vi} from "vitest";
import type {ChannelCheck} from "../../discord/access.js";
import type {SendOutcome} from "../../discord/index.js";
import {TestNotificationRequest} from "../../index.js";
import {sampleRoute} from "../../lib/samples.js";
import {DEFAULT_CHANNEL} from "../../lib/settings.js";
import {sendTestNotification} from "../../lib/testNotification.js";

const chat = "111111111111111111";
const server = "333333333333333333";
const place = {guildId: server, guildIcon: null, guildName: "Demo", channelName: "test"};
const ok: ChannelCheck = {verdict: "ok", brief: null, label: null, problems: [], place};
const CHECK = "Check the selected server and the bot’s channel permissions.";
const SEND = "Discord did not confirm the test. Check the channel before retrying.";

/** What the admin reads on the dashboard, and what the controller log says. */
async function attempt(check: ChannelCheck | Promise<ChannelCheck>, outcome: SendOutcome = {sent: 1}) {
	const warn = vi.fn();
	const bot = {checkChannel: async () => check, send: async () => outcome};
	const request = new TestNotificationRequest("AUTOSAVE", null, chat, null, server, "{content}");
	const route = () => sampleRoute("AUTOSAVE", field => (field === DEFAULT_CHANNEL ? chat : null));
	const shown = await sendTestNotification(bot, request, "Dev One", route, warn)
		.then(() => "sent", (err: Error) => err.message);
	const start = `[Chat Relay] Test notification to channel ${chat} failed. Reason: `;
	return {shown, logged: warn.mock.calls.flat().map(text => text.replace(start, "log: "))};
}

it("shows why the bot cannot use the channel of a test, and keeps Discord responses out of the log", async () => {
	expect(await attempt(Promise.reject(Object.create(null)))).toEqual({
		shown: CHECK, logged: ["log: the channel could not be checked"],
	});
	const problems = ["the bot cannot see it", "raw details"];
	expect(await attempt({...ok, verdict: "refused", brief: "no access", problems})).toEqual({
		shown: `${CHECK} Reason: no access.`, logged: ["log: no access"],
	});
	expect(await attempt({...ok, verdict: "unchecked", problems: ["raw details"]})).toEqual({
		shown: CHECK, logged: ["log: the channel could not be checked"],
	});
	expect(await attempt({...ok, place: {...place, guildId: "444444444444444444"}})).toEqual({
		shown: CHECK, logged: ["log: it is not on the selected server"],
	});
});

it("shows why Discord refused a test, and logs any other failure", async () => {
	const reason = "it does not exist";
	expect(await attempt(ok, {sent: 0, stopped: {kind: "refused", reason}})).toEqual({
		shown: `${SEND} Reason: ${reason}.`, logged: [`log: ${reason}`],
	});
	const error = new DiscordAPIError({code: 50035, message: "secret answer"}, 50035, 400, "POST", "secret", {});
	expect(await attempt(ok, {sent: 0, stopped: {kind: "failed", error}})).toEqual({
		shown: SEND, logged: ["log: HTTP 400, Discord code 50035"],
	});
	expect(await attempt(ok, {sent: 0, stopped: {kind: "failed", error: new Error("socket closed")}})).toEqual({
		shown: SEND, logged: ["log: send failed"],
	});
	const network = Object.assign(new Error("private"), {code: "ECONNRESET"});
	const invalid = Object.defineProperty(new Error(), "status", {get() { throw new Error(); }});
	for (const [failure, details] of [[network, "ECONNRESET"], [invalid, "send failed"]] as const) {
		expect(await attempt(ok, {sent: 0, stopped: {kind: "failed", error: failure}})).toEqual({
			shown: SEND, logged: [`log: ${details}`],
		});
	}
	expect(await attempt(ok, {sent: 0})).toEqual({shown: SEND, logged: ["log: nothing was sent"]});
});

it("logs nothing when a test arrives", async () => {
	expect(await attempt(ok)).toEqual({shown: "sent", logged: []});
});
