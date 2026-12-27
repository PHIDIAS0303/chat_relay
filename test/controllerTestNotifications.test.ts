import {describe, expect, vi} from "vitest";
import {DiscordBot} from "../discord/index.js";
import {TestNotificationRequest} from "../index.js";
import {fromControl, startController} from "./controller.js";
import {CHAT, GUILD, it, OTHER} from "./controllerFixtures.js";

vi.mock("../lib/exportedIcons.js", () => import("./publishedIcons.js"));

describe("Test notifications", () => {
	const test = (instanceId: number | null = null, chat = CHAT) => (
		new TestNotificationRequest("AUTOSAVE", instanceId, chat, null, GUILD, "[{instance_name}] {content}")
	);

	it("allow four at once for each connection, then one every two seconds", async ({start, bot}) => {
		const {call} = await start();
		for (let i = 0; i < 4; i++) { await call(test()); }
		await expect(call(test())).rejects.toThrow("Wait a few seconds");
		expect(bot.send).toHaveBeenCalledTimes(4);
		await call(test(), fromControl(2));
		await vi.advanceTimersByTimeAsync(1999);
		await expect(call(test())).rejects.toThrow("Wait a few seconds");
		await vi.advanceTimersByTimeAsync(1);
		await call(test());
		await expect(call(test())).rejects.toThrow("Wait a few seconds");
		expect(bot.send).toHaveBeenCalledTimes(6);
	});

	it("are logged with their channels once they were sent", async ({start, bot: _bot}) => {
		const {call, logger} = await start();
		await expect(call(test(null, OTHER))).rejects.toThrow("The saved route is missing or has changed.");
		expect(logger.info).not.toHaveBeenCalled();
		await call(test());
		expect(logger.info.mock.calls).toEqual([[`[Chat Relay] Sent AUTOSAVE test to ${CHAT}`]]);
	});

	it("count refused attempts too", async ({start}) => {
		const {call} = await start();
		for (let i = 0; i < 4; i++) { await expect(call(test(9))).rejects.toThrow("Choose an available instance."); }
		await expect(call(test(9))).rejects.toThrow("Wait a few seconds");
	});

	it.for([
		["unknown", 9], ["deleted", 2], ["a template", 3],
	] as const)("refuse an instance that is %s before asking Discord", async ([_state, id], {start, bot}) => {
		const {call} = await start({}, {instances: [
			{id: 1}, {id: 2, status: "deleted"}, {id: 3, settings: {"instance.is_template": true}},
		]});
		await expect(call(test(id))).rejects.toThrow("Choose an available instance.");
		expect(bot.checkChannel).not.toHaveBeenCalled();
		expect(bot.send).not.toHaveBeenCalled();
	});

	it("go to the saved channel of the instance under its own name", async ({start, bot}) => {
		const {call} = await start({}, {instances: [{id: 1, settings: {"chat_relay.channel_id": OTHER}}]});
		await expect(call(test(1))).rejects.toThrow("The saved route is missing or has changed.");
		await call(test(1, OTHER));
		expect(bot.send.mock.calls).toEqual([[OTHER, "[Instance 1] Autosave complete · `_autosave2.zip` -test"]]);
	});

	type Listed = Awaited<ReturnType<typeof startController>>["records"][number];

	it.for([
		["is deleted", (record: Listed) => { record.status = "deleted"; }, "Choose an available instance."],
		["changes channel", (record: Listed) => (
			record.config.set("chat_relay.channel_id", OTHER)
		), "The saved route is missing or has changed."],
	] as const)("stop when the instance %s while its channel is checked", async (
		[_event, change, message], {start, bot},
	) => {
		const {call, records} = await start();
		const checked = await DiscordBot.prototype.checkChannel(CHAT);
		bot.checkChannel.mockImplementationOnce(async () => {
			change(records[0]);
			return checked;
		});
		await expect(call(test(1))).rejects.toThrow(message);
		expect(bot.send).not.toHaveBeenCalled();
	});
});
