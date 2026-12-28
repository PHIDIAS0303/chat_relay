import {describe, expect, vi} from "vitest";
import {DiscordBot} from "../discord/index.js";
import {ListChannelsRequest, ListServersRequest} from "../index.js";
import {GUILD, it} from "./controllerFixtures.js";

vi.mock("../lib/exportedIcons.js", () => import("./publishedIcons.js"));

describe("Cluster events", () => {
	it("name the instance and its status, and the host or its ID", async ({start, bot}) => {
		const {hooks, records, controller} = await start({
			"chat_relay.message_template": "[{instance_name}] {content}",
		});
		controller.hosts.set(5, {name: "East"});
		await hooks.instanceStatusChanged.invoke(records[0], "starting");
		await hooks.hostConnectionEvent.invoke({id: 5}, "connect");
		await hooks.hostConnectionEvent.invoke({id: 6}, "close");
		await vi.waitFor(() => expect(bot.send).toHaveBeenCalledTimes(3));
		expect(bot.send.mock.calls.map(([, text]) => text)).toEqual([
			expect.stringMatching(/^\[Instance 1\] .*(start|running|online)/i),
			expect.stringMatching(/^\[East\] /), expect.stringMatching(/^\[6\] /),
		]);
	});

	it("tell an unanswered server or channel list from an empty one", async ({start}) => {
		const {call} = await start();
		const servers = vi.spyOn(DiscordBot.prototype, "listServers").mockResolvedValue(null);
		const channels = vi.spyOn(DiscordBot.prototype, "listChannels").mockResolvedValue(null);
		expect(await call(new ListServersRequest())).toEqual({listed: false, servers: []});
		expect(await call(new ListChannelsRequest(GUILD))).toEqual({listed: false, channels: []});
		servers.mockResolvedValue([]);
		channels.mockResolvedValue([]);
		expect(await call(new ListServersRequest())).toEqual({listed: true, servers: []});
		expect(await call(new ListChannelsRequest(GUILD))).toEqual({listed: true, channels: []});
	});
});
