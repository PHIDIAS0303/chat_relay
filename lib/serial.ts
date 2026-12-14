/**
 * Runs what it is given one at a time, in the order it was given. One that fails is the failure
 * of whoever asked for it, and does not stop the ones after it.
 */
export class Serial {
	private chain: Promise<unknown> = Promise.resolve();

	run<T>(task: () => Promise<T>): Promise<T> {
		const result = this.chain.then(task, task);
		this.chain = result.catch(() => {});
		return result;
	}
}
