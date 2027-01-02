import {onTestFinished, vi} from "vitest";

/**
 * From here on this test waits in no time: after pending promise callbacks, the clock jumps to the next timer. It also
 * replaces node:timers/promises, which Vitest leaves alone unless it is asked. Returns how many milliseconds passed.
 */
export function skipWaits() {
	vi.useFakeTimers({fakeNodeBuiltins: true, toFake: ["setTimeout", "clearTimeout", "Date"]});
	vi.setTimerTickMode("nextTimerAsync");
	onTestFinished(() => { vi.useRealTimers(); });
	const start = Date.now();
	return () => Date.now() - start;
}
