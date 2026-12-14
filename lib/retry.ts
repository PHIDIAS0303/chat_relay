/**
 * Runs something again later, and later still each time it is asked to: after `firstMs`, then
 * twice as long, up to `maxMs`. For what failed for a reason that passes, such as Discord not
 * answering.
 */
export class RetrySchedule {
	private delay: number;
	private timer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly firstMs: number,
		private readonly maxMs: number,
		private readonly run: () => void,
	) {
		this.delay = firstMs;
	}

	/** Run once more, after the wait that is due. One run is waiting at a time. */
	schedule(): void {
		this.cancel();

		this.timer = setTimeout(() => {
			this.timer = null;
			this.run();
		}, this.delay);
		// The timer alone does not keep the process running.
		this.timer.unref?.();
		this.delay = Math.min(this.delay * 2, this.maxMs);
	}

	/** Drop the run that is waiting. The next wait is as long as it was going to be. */
	cancel(): void {
		if (this.timer !== null) { clearTimeout(this.timer); }
		this.timer = null;
	}

	/** It worked, or will not be tried again: the next wait is the first one. */
	reset(): void {
		this.cancel();
		this.delay = this.firstMs;
	}
}
