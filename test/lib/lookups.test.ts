import {describe, expect, it} from "vitest";

import {MAX_TOKEN_LENGTH, cleanTokenInput, type CheckVerdict} from "../../index.js";
import {LookupCache, saveable} from "../../lib/lookups.js";

interface Answer {
	readonly verdict: CheckVerdict;
}

/** A controller that answers when the test says so, and counts what it was asked. */
function controller() {
	const asked: string[] = [];
	const waiting = new Map<string, {resolve(answer: Answer): void, reject(err: Error): void}>();
	const ask = (key: string) => new Promise<Answer>((resolve, reject) => {
		asked.push(key);
		waiting.set(key, {resolve, reject});
	});

	return {asked, ask, answer: (key: string, verdict: CheckVerdict) => waiting.get(key)?.resolve({verdict})};
}

describe("LookupCache", () => {
	it("a missing permission skips field, timer and save checks without blocking a config edit", async () => {
		const {asked, ask} = controller();
		const cache = new LookupCache(ask, false);
		cache.request("field");
		expect(cache.get("field")).toEqual({state: "denied"});
		await cache.refresh("timer");
		cache.clear();
		expect(saveable(await cache.settled("review"))).toBe("yes");
		expect(asked).toEqual([]);
	});

	it("invalidates failed lists without fetching hidden lists or interrupting active requests", async () => {
		const {asked, ask, answer} = controller();
		const cache = new LookupCache(ask);
		for (const key of ["healthy", "visible", "hidden", "pending"]) { cache.request(key); }
		answer("healthy", "ok");
		answer("visible", "unchecked");
		answer("hidden", "unchecked");
		await cache.settled("visible");
		cache.invalidateWhere(entry => entry.state !== "answered" || entry.result.verdict === "unchecked");
		expect(cache.get("hidden")).toBeUndefined();
		for (const key of ["healthy", "visible", "pending"]) { cache.request(key); }
		expect(asked).toEqual(["healthy", "visible", "hidden", "pending", "visible"]);
		answer("pending", "ok");
		answer("visible", "ok");
		expect(saveable(await cache.settled("visible"))).toBe("yes");
	});

	it("asks once for a value that three rows show, and gives all of them the same answer", async () => {
		const {asked, ask, answer} = controller();
		const cache = new LookupCache(ask);

		// The default row, and two instance rows behind it.
		cache.request("123");
		cache.request("123");
		cache.request("123");
		expect(cache.get("123")).toEqual({state: "asking"});

		answer("123", "ok");
		const entry = await cache.settled("123");

		expect(entry).toEqual({state: "answered", result: {verdict: "ok"}});
		expect(cache.get("123")).toBe(entry);
		expect(asked).toEqual(["123"]);
	});

	it("keeps a warning while refreshing, coalesces checks and clears on recovery", async () => {
		const {asked, ask, answer} = controller();
		const cache = new LookupCache(ask);
		cache.request("123");
		answer("123", "refused");
		await cache.settled("123");
		const first = cache.refresh("123");
		expect(cache.refresh("123")).toBe(first);
		expect(saveable(cache.get("123"))).toBe("no");
		const saving = cache.settled("123");
		answer("123", "ok");
		expect(saveable(await saving)).toBe("yes");
		expect(asked).toEqual(["123", "123"]);
	});

	it("does not overwrite a fresh verdict when an earlier refresh arrives after a clear", async () => {
		const requests: ((answer: Answer) => void)[] = [];
		const cache = new LookupCache(() => new Promise<Answer>(resolve => { requests.push(resolve); }));
		const stale = cache.refresh("123");
		cache.clear();
		const current = cache.refresh("123");
		requests[0]({verdict: "ok"});
		await stale;
		expect(cache.refresh("123")).toBe(current);
		requests[1]({verdict: "refused"});
		await current;
		expect(saveable(cache.get("123"))).toBe("no");
	});

	it("settles a value nobody asked about yet by asking", async () => {
		const ask = async (key: string): Promise<Answer> => ({verdict: key === "bad" ? "refused" : "ok"});
		const cache = new LookupCache(ask);

		expect(await cache.settled("bad")).toEqual({state: "answered", result: {verdict: "refused"}});
	});

	it("can retry a control link that threw before returning a promise", async () => {
		let connected = false;
		const cache = new LookupCache(() => {
			if (!connected) { throw new Error("Connection closed"); }
			return Promise.resolve("restored");
		});
		expect(await cache.settled("123")).toEqual({state: "failed"});
		connected = true;
		await cache.refresh("123");
		expect(cache.get("123")).toEqual({state: "answered", result: "restored"});
	});

	it("marks a value whose request failed, without an answer", async () => {
		const cache = new LookupCache(async (): Promise<Answer> => { throw new Error("Permission denied"); });

		expect(await cache.settled("123")).toEqual({state: "failed"});
	});

	it("asks again after it was cleared, and drops an answer that was asked for before", async () => {
		const {asked, ask, answer} = controller();
		const cache = new LookupCache(ask);

		// Asked while no bot was connected: the answer is about that time.
		cache.request("123");
		const before = cache.settled("123");
		cache.clear();
		answer("123", "unchecked");
		await before;
		expect(cache.get("123")).toBeUndefined();

		cache.request("123");
		answer("123", "ok");

		expect(await cache.settled("123")).toEqual({state: "answered", result: {verdict: "ok"}});
		expect(asked).toEqual(["123", "123"]);
	});
});

describe("saveable", () => {
	it.each([
		[undefined, "checking"],
		[{state: "asking"}, "checking"],
		[{state: "answered", result: {verdict: "ok"}}, "yes"],
		[{state: "answered", result: {verdict: "refused"}}, "no"],
		// Nothing is known: a channel has to be enterable before the bot is connected.
		[{state: "answered", result: {verdict: "unchecked"}}, "yes"],
		[{state: "failed"}, "yes"],
	] as const)("says of %j: %s", (lookup, expected) => {
		expect(saveable(lookup)).toBe(expected);
	});
});

describe("cleanTokenInput", () => {
	it("keeps a token, without what a paste brings with it, up to a length no token has", () => {
		expect(cleanTokenInput("  AbC123_-x.YzA_9-.q-W_e4RtY \r\n")).toBe("AbC123_-x.YzA_9-.q-W_e4RtY");
		expect(cleanTokenInput("a".repeat(500))).toHaveLength(MAX_TOKEN_LENGTH);
	});
});
