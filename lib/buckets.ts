interface Bucket {
	tokens: number;
	updated: number;
	limited: boolean;
}

/**
 * A token bucket per key: `size` at once, then `refillPerSecond`. For something that arrives
 * faster than it may be passed on, such as a busy Discord channel into Factorio's chat.
 */
export class TokenBuckets {
	private readonly buckets = new Map<string, Bucket>();

	constructor(
		private readonly size: number,
		private readonly refillPerSecond: number,
		/** Called when a key runs dry, and not again until its bucket was full once more. */
		private readonly onLimited: (key: string) => void,
		// Only elapsed time should refill a bucket, even when the system clock is corrected.
		private readonly now: () => number = () => performance.now(),
	) {}

	/** Take one token for `key`. False when there is none, and what asked is to be dropped. */
	take(key: string): boolean {
		const now = this.now();
		let bucket = this.buckets.get(key);

		if (!bucket) {
			bucket = {tokens: this.size, updated: now, limited: false};
			this.buckets.set(key, bucket);
		}

		bucket.tokens = Math.min(this.size, bucket.tokens + ((now - bucket.updated) / 1000) * this.refillPerSecond);
		bucket.updated = now;

		// Say it again once the key has calmed down.
		if (bucket.tokens >= this.size) { bucket.limited = false; }

		if (bucket.tokens < 1) {
			if (!bucket.limited) {
				bucket.limited = true;
				this.onLimited(key);
			}

			return false;
		}

		bucket.tokens -= 1;
		return true;
	}

	/** Every key has a full bucket again. */
	clear(): void {
		this.buckets.clear();
	}
}
