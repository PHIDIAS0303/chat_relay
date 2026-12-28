import {afterEach, expect, it, vi} from "vitest";
import {AtlasClient} from "../../lib/atlas.js";

const channel = "111111111111111111";
const world = "8231b5a5-a6bc-428e-85c1-8c910ca9439d";
const secret = "secret-token";
const headers = {
	"content-type": "image/jpeg", "content-length": "4", "x-atlas-size": "512x512",
	"x-atlas-instance": "1", "x-atlas-channel": channel, "x-atlas-share": "coop", "x-atlas-world": world,
};
const jpeg = [255, 216, 255, 217];

function answer(changed: Record<string, string> = {}, status = 200, bytes = jpeg) {
	return async () => new Response(Buffer.from(bytes), {status, headers: {...headers, ...changed}});
}

/** The reason that is logged when Atlas answers like this. */
async function reasonFor(request: typeof fetch, allowed = async () => true) {
	vi.stubGlobal("fetch", request);
	const warn = vi.fn();
	const client = new AtlasClient({
		CHAT_RELAY_ATLAS_URL: `https://atlas.example/v1/ping?key=${secret}`, CHAT_RELAY_ATLAS_TOKEN: secret,
		CHAT_RELAY_ATLAS_SHARE: "coop", CHAT_RELAY_ATLAS_INSTANCE: "1",
		CHAT_RELAY_ATLAS_WORLD: world, CHAT_RELAY_ATLAS_CHANNEL: channel,
	}, warn);
	const point = {x: 1, y: 2, surface: "nauvis"};
	const load = client.forPing({instanceId: 1, worldId: world, point, sentAt: Date.now()}, () => true)!;
	expect(await load(channel, allowed)).toBeUndefined();
	const [text] = warn.mock.calls.flat();
	const [start, reason] = text.split(" Reason: ");
	expect(start).toBe("[Chat Relay] Atlas preview unavailable. Sending coordinates only.");
	expect(text).not.toMatch(/secret|atlas\.example/);
	return reason;
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it.each([
	["HTTP 403", answer({}, 403)],
	["wrong content type", answer({"content-type": `text/${secret}`})],
	["encoded answer", answer({"content-encoding": secret})],
	["invalid length", answer({"content-length": "1048577"})],
	["wrong world", answer({"x-atlas-world": secret})],
	["wrong channel", answer({"x-atlas-channel": secret})],
	["wrong instance", answer({"x-atlas-instance": secret})],
	["wrong share", answer({"x-atlas-share": secret})],
	["wrong image size", answer({"x-atlas-size": secret})],
	["not a complete JPEG", answer({}, 200, [1, 2, 3, 4])],
	["not a complete JPEG", answer({"content-length": "6"})],
	["image download failed", answer({}, 200, [...jpeg, 0])],
])("logs which check of the Atlas map failed: %s", async (reason, request) => {
	expect(await reasonFor(request)).toBe(reason);
});

it("logs why Atlas could not be reached, without the message of the error", async () => {
	const cause = Object.assign(new Error(secret), {code: "ECONNREFUSED"});
	expect(await reasonFor(async () => { throw new TypeError(secret, {cause}); })).toBe("request failed, ECONNREFUSED");
	expect(await reasonFor(async () => { throw Object.assign(new Error(secret), {code: secret}); }))
		.toBe("request failed");
	expect(await reasonFor(answer(), async () => { throw new Error(secret); })).toBe("permission check failed");
});

it("logs that Atlas did not answer in time", async () => {
	vi.useFakeTimers();
	const hang: typeof fetch = (_url, options) => new Promise((_resolve, reject) => {
		options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason));
	});
	const reason = reasonFor(hang);
	await vi.advanceTimersByTimeAsync(2000);
	expect(await reason).toBe("request not finished in 2000 ms");
});

it("logs that the permission check took all the time", async () => {
	vi.useFakeTimers();
	const request = vi.fn(answer());
	const reason = reasonFor(request, () => new Promise(() => {}));
	await vi.advanceTimersByTimeAsync(2000);
	expect(await reason).toBe("permission check not finished in 2000 ms");
	expect(request).not.toHaveBeenCalled();
});
