import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

import {RetrySchedule} from "../../lib/retry.js";

const SECOND = 1000;

describe("RetrySchedule", () => {
	beforeEach(() => { vi.useFakeTimers(); });
	afterEach(() => { vi.useRealTimers(); });

	it("runs again after the first wait, and not before", () => {
		const run = vi.fn();
		new RetrySchedule(30 * SECOND, 900 * SECOND, run).schedule();

		vi.advanceTimersByTime(30 * SECOND - 1);
		expect(run).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1);
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("waits twice as long each time it fails again, up to the longest wait", () => {
		const waits: number[] = [];
		let last = 0;
		const retry: RetrySchedule = new RetrySchedule(30 * SECOND, 900 * SECOND, () => {
			waits.push((Date.now() - last) / SECOND);
			last = Date.now();
			// It failed again.
			if (waits.length < 7) { retry.schedule(); }
		});

		last = Date.now();
		retry.schedule();
		vi.runAllTimers();

		expect(waits).toEqual([30, 60, 120, 240, 480, 900, 900]);
	});

	it("starts from the first wait again once it worked", () => {
		const run = vi.fn();
		const retry = new RetrySchedule(30 * SECOND, 900 * SECOND, run);

		retry.schedule();
		vi.advanceTimersByTime(30 * SECOND);
		retry.reset();
		retry.schedule();
		vi.advanceTimersByTime(30 * SECOND);

		expect(run).toHaveBeenCalledTimes(2);
	});

	it("does not run what was cancelled, as at shutdown", () => {
		const run = vi.fn();
		const retry = new RetrySchedule(30 * SECOND, 900 * SECOND, run);

		retry.schedule();
		retry.cancel();
		vi.runAllTimers();

		expect(run).not.toHaveBeenCalled();
	});

	it("keeps one run waiting, however often it is asked", () => {
		const run = vi.fn();
		const retry = new RetrySchedule(30 * SECOND, 900 * SECOND, run);

		retry.schedule();
		retry.schedule();
		vi.runAllTimers();

		expect(run).toHaveBeenCalledTimes(1);
	});
});
