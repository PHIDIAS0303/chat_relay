import {afterEach, describe, expect, it, vi} from "vitest";
import {AtlasClient} from "../../lib/atlas.js";

const channel = "111111111111111111";
const world = "8231b5a5-a6bc-428e-85c1-8c910ca9439d";
const jpeg = Buffer.from([255, 216, 255, 217]);
const point = {x: -23.5, y: 18, surface: "nauvis"};

function setup() {
	const env = {
		CHAT_RELAY_ATLAS_URL: "http://127.0.0.1:9101/v1/ping", CHAT_RELAY_ATLAS_TOKEN: "test",
		CHAT_RELAY_ATLAS_SHARE: "coop", CHAT_RELAY_ATLAS_INSTANCE: "1",
		CHAT_RELAY_ATLAS_WORLD: world, CHAT_RELAY_ATLAS_CHANNEL: channel,
	};
	const request = vi.fn(async () => new Response(jpeg, {headers: {
		"content-type": "image/jpeg", "content-length": "4", "x-atlas-size": "512x512",
		"x-atlas-instance": "1", "x-atlas-channel": channel, "x-atlas-share": "coop", "x-atlas-world": world,
	}}));
	vi.stubGlobal("fetch", request);
	const warn = vi.fn();
	const client = new AtlasClient(env, warn);
	const source = {instanceId: 1, worldId: world, point, sentAt: Date.now()};
	const load = client.forPing(source, () => true)!;
	return {client, env, request, warn, source, load};
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("private Atlas ping requests", () => {
	it("sends only the authorized point and identity to the fixed endpoint", async () => {
		const {load, env, source, request} = setup();
		expect(await load(channel, async () => true)).toEqual(jpeg);
		expect(request).toHaveBeenCalledWith(env.CHAT_RELAY_ATLAS_URL, expect.objectContaining({
			redirect: "error", method: "POST",
			headers: {"Content-Type": "application/json", Authorization: "Bearer test"},
			body: JSON.stringify({
				shareId: "coop", channelId: channel, instanceId: 1, worldId: world, sentAt: source.sentAt, ...point,
			}),
		}));
	});

	it("leaves legacy, stale, disabled, rerouted and unpermitted pings as text", async () => {
		const {client, env, load, request, source} = setup();
		expect(client.forPing({...source, worldId: ""}, () => true)).toBeUndefined();
		expect(client.forPing({...source, sentAt: 0}, () => true)).toBeUndefined();
		expect(client.forPing(source, () => false)).toBeUndefined();
		expect(await load("other", async () => true)).toBeUndefined();
		expect(await load(channel, async () => false)).toBeUndefined();
		env.CHAT_RELAY_ATLAS_URL = "http://atlas.example/v1/ping";
		expect(client.forPing(source, () => true)).toBeUndefined();
		expect(request).not.toHaveBeenCalled();
	});

	it("falls back on a provider failure or invalid response and bounds warnings", async () => {
		const {load, request, warn} = setup();
		request.mockRejectedValueOnce(new Error("private")).mockResolvedValueOnce(new Response("no image"));
		expect(await load(channel, async () => true)).toBeUndefined();
		expect(await load(channel, async () => true)).toBeUndefined();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(warn.mock.calls)).not.toContain("private");
	});

	it.each([
		["x-atlas-world", "different"],
		["x-atlas-channel", "222222222222222222"],
		["content-length", "1048577"],
		["content-length", "6"],
	])("rejects a mismatched %s header (%s)", async (header, value) => {
		const {request, load} = setup();
		const response = await request();
		response.headers.set(header, value);
		request.mockResolvedValueOnce(response);
		expect(await load(channel, async () => true)).toBeUndefined();
	});

	it("leaves time to render after a slow Discord permission check", async () => {
		vi.useFakeTimers();
		const {load, request} = setup();
		const response = await request();
		request.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(response), 350)));
		const result = load(channel, () => new Promise(resolve => setTimeout(() => resolve(true), 930)));
		await vi.advanceTimersByTimeAsync(1280);
		expect(await result).toEqual(jpeg);
	});

	it("limits bursts, releases stalled permission checks and ignores late approvals", async () => {
		vi.useFakeTimers();
		const {load, request} = setup();
		const gate = Promise.withResolvers<boolean>();
		const jobs = [load(channel, () => gate.promise), load(channel, () => gate.promise)];
		expect(await load(channel, async () => true)).toBeUndefined();
		await vi.advanceTimersByTimeAsync(2001);
		expect(await Promise.all(jobs)).toEqual([undefined, undefined]);
		gate.resolve(true);
		expect(request).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1100);
		expect(await load(channel, async () => true)).toEqual(jpeg);
	});

	it("drops a late image after the share is changed", async () => {
		const {env, load, request} = setup();
		const result = load(channel, async () => true);
		await Promise.resolve();
		await Promise.resolve();
		expect(request).toHaveBeenCalledTimes(1);
		env.CHAT_RELAY_ATLAS_SHARE = "another";
		expect(await result).toBeUndefined();
	});
});
