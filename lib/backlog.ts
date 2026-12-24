/**
 * Limits how much work waits at the same time for each key, such as chat lines for a Discord channel that is slow to
 * take them. What does not fit is dropped.
 */
export class Backlog<Key> {
	private readonly waiting = new Map<Key, number>();
	private readonly full = new Set<Key>();

	constructor(
		private readonly limit: number,
		/** Called when a key is full, and not again until all of its work is done. */
		private readonly onFull: (key: Key) => void,
	) {}

	async run(key: Key, work: () => Promise<void>): Promise<void> {
		const count = this.waiting.get(key) ?? 0;
		if (count >= this.limit) {
			if (!this.full.has(key)) {
				this.full.add(key);
				this.onFull(key);
			}
			return;
		}
		this.waiting.set(key, count + 1);
		try { await work(); } finally { this.finish(key); }
	}

	private finish(key: Key) {
		const left = this.waiting.get(key)! - 1;
		if (left) {
			this.waiting.set(key, left);
		} else {
			this.waiting.delete(key);
			this.full.delete(key);
		}
	}
}
