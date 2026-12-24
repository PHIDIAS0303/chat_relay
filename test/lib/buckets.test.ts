import {describe, expect, it, onTestFinished, vi} from "vitest";

import {TokenBuckets} from "../../lib/buckets.js";

const setup = () => {
	const clock = {now: 0};
	const onLimited = vi.fn();
	// Five at once, then one every two seconds.
	const buckets = new TokenBuckets(5, 0.5, onLimited, () => clock.now);
	const take = (key: string, times: number) => Array.from({length: times}, () => buckets.take(key));

	return {buckets, clock, onLimited, take};
};

describe("TokenBuckets", () => {
	it.each([0.5, 1])("refills at %s per second despite changes to the system clock", rate => {
		vi.useFakeTimers();
		onTestFinished(() => { vi.useRealTimers(); });
		const limited = vi.fn();
		const buckets = new TokenBuckets(5, rate, limited);
		expect(buckets.take("a")).toBe(true);
		vi.setSystemTime(Date.now() - 60_000);
		for (let i = 0; i < 4; i++) { expect(buckets.take("a")).toBe(true); }
		expect(limited).not.toHaveBeenCalled();

		vi.setSystemTime(Date.now() + 120_000);
		expect(buckets.take("a")).toBe(false);
		vi.advanceTimersByTime(1000 / rate - 1);
		expect(buckets.take("a")).toBe(false);
		vi.advanceTimersByTime(1);
		expect(buckets.take("a")).toBe(true);
		expect(buckets.take("a")).toBe(false);
		expect(limited).toHaveBeenCalledTimes(1);
	});

	it("passes as many at once as the bucket holds, and no more", () => {
		const {take} = setup();

		expect(take("a", 6)).toEqual([true, true, true, true, true, false]);
	});

	it("passes one more for every refill", () => {
		const {clock, take} = setup();
		take("a", 5);

		clock.now = 1999;
		expect(take("a", 1)).toEqual([false]);

		clock.now = 2000;
		expect(take("a", 2)).toEqual([true, false]);
	});

	it("keeps a bucket per key", () => {
		const {take} = setup();
		take("a", 6);

		expect(take("b", 1)).toEqual([true]);
	});

	it("says once that a key ran dry, and again after its bucket was full", () => {
		const {clock, onLimited, take} = setup();
		take("a", 8);
		expect(onLimited).toHaveBeenCalledTimes(1);
		expect(onLimited).toHaveBeenCalledWith("a");

		// Half full: still the same burst.
		clock.now = 5000;
		take("a", 4);
		expect(onLimited).toHaveBeenCalledTimes(1);

		clock.now = 60_000;
		take("a", 6);
		expect(onLimited).toHaveBeenCalledTimes(2);
	});

	it("never holds more than the bucket's size", () => {
		const {clock, take} = setup();
		clock.now = 3_600_000;

		expect(take("a", 6)).toEqual([true, true, true, true, true, false]);
	});

	it("starts every key full again once it is cleared", () => {
		const {buckets, take} = setup();
		take("a", 6);
		buckets.clear();

		expect(take("a", 1)).toEqual([true]);
	});
});
