import type {IconJob} from "../index.js";
import type {IconSync} from "./iconSync.js";

/** Progress is disposable. Recovery always reads the durable create journal and live inventory. */
export class IconJobs {
	private readonly jobs = new Map<string, {job: IconJob; stop: AbortController; done: Promise<void>}>();

	constructor(
		private readonly icons: IconSync,
		/** The cause is for the log. The job itself goes to the dashboard. */
		private readonly finished: (operator: string, job: IconJob, cause?: unknown) => void,
	) {}

	start(operator: string, id: string) {
		const previous = this.status(operator);
		if (previous?.id === id) { return previous; }
		if (previous?.state === "running" || previous?.state === "stopping") {
			throw new Error("A sync is already running");
		}
		const job: IconJob = {id, ...this.icons.pending(operator, id), state: "running", created: 0};
		const stop = new AbortController();
		const done = this.icons.apply(operator, id, stop.signal, () => { job.created += 1; }).then(
			() => {
				job.state = "complete";
				return undefined;
			},
			error => {
				const {aborted, reason} = stop.signal;
				job.state = aborted && (error === reason || error?.cause === reason) ? "cancelled" : "failed";
				return error;
			},
		).then(cause => this.finished(operator, {...job}, cause));
		this.jobs.set(operator, {job, stop, done});
		return {...job};
	}

	status(operator: string, cancelId?: string) {
		const current = this.jobs.get(operator);
		if (current && current.job.id === cancelId && current.job.state === "running") {
			current.job.state = "stopping";
			current.stop.abort();
		}
		return current && {...current.job};
	}

	async shutdown() {
		for (const {stop} of this.jobs.values()) { stop.abort(); }
		await Promise.all([...this.jobs.values()].map(entry => entry.done));
	}
}
