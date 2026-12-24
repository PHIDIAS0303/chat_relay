import {describe, expect, it, vi} from "vitest";
import {watchIcons} from "../../lib/iconWatcher.js";

describe("Application emoji registry and synchronization", () => {
	it("allows a controller to disable all scheduled inventory reads", async () => {
		vi.useFakeTimers();
		try {
			const scan = vi.fn(async () => {});
			const stop = new AbortController();
			const watcher = watchIcons(scan, vi.fn(), stop.signal, false);
			watcher.connected();
			watcher.changed();
			await vi.advanceTimersByTimeAsync(500_000);
			expect(scan).not.toHaveBeenCalled();
			stop.abort();
		} finally { vi.useRealTimers(); }
	});

	it("queues one immediate refresh when the session changes during an inventory read", async () => {
		vi.useFakeTimers();
		try {
			const first = Promise.withResolvers<void>();
			const scan = vi.fn(async () => {}).mockReturnValueOnce(first.promise);
			const stop = new AbortController();
			const watcher = watchIcons(scan, vi.fn(), stop.signal);
			watcher.connected();
			await vi.advanceTimersByTimeAsync(1);
			watcher.changed();
			watcher.connected();
			watcher.connected();
			watcher.changed();
			await vi.advanceTimersByTimeAsync(3000);
			expect(scan).toHaveBeenCalledOnce();
			first.resolve();
			await vi.advanceTimersByTimeAsync(1);
			expect(scan).toHaveBeenCalledTimes(2);
			stop.abort();
			watcher.connected();
			await vi.advanceTimersByTimeAsync(240_000);
			expect(scan).toHaveBeenCalledTimes(2);
		} finally { vi.useRealTimers(); }
	});

	it("coalesces export changes, checks periodically and stops on shutdown", async () => {
		vi.useFakeTimers();
		try {
			const scan = vi.fn(async () => {});
			const stop = new AbortController();
			const {changed} = watchIcons(scan, vi.fn(), stop.signal);
			changed();
			changed();
			await vi.advanceTimersByTimeAsync(2000);
			expect(scan).toHaveBeenCalledOnce();
			await vi.advanceTimersByTimeAsync(240_000);
			expect(scan).toHaveBeenCalledTimes(2);
			changed();
			await vi.advanceTimersByTimeAsync(2000);
			expect(scan).toHaveBeenCalledTimes(3);
			stop.abort();
			await vi.advanceTimersByTimeAsync(500_000);
			expect(scan).toHaveBeenCalledTimes(3);
		} finally { vi.useRealTimers(); }
	});
});
