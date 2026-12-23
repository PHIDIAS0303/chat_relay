/** One line for the controller log about how the relay is set up. */
export interface Diagnostic {
	readonly level: "verbose" | "info" | "warn";
	readonly text: string;
}

export type DiagnosticWriter = (diagnostic: Diagnostic) => void;

/** What went wrong, with where: the stack of an error, and anything else as text. */
export const stackOf = (err: unknown): string => (err as {stack?: string} | null)?.stack ?? String(err);

/**
 * Writes the state of something that is checked again and again. A line is written when
 * it first appears and not again while it stays true, so a check that runs on every config
 * change does not repeat itself.
 */
export class ChangeReporter {
	private previous = new Set<string>();

	constructor(private readonly write: DiagnosticWriter) {}

	report(current: readonly Diagnostic[]): void {
		for (const diagnostic of current) {
			if (!this.previous.has(diagnostic.text)) { this.write(diagnostic); }
		}

		this.previous = new Set(current.map(diagnostic => diagnostic.text));
	}

	/** Forget what was written, so the next report writes everything. */
	reset(): void {
		this.previous.clear();
	}
}

/**
 * Runs something once per key. For a failure that repeats on every chat line, which is how
 * one bad channel turns into a 10k-line log file.
 */
export class OncePerKey<K> {
	private readonly seen = new Set<K>();

	once(key: K, run: () => void): void {
		if (this.seen.has(key)) { return; }

		this.seen.add(key);
		run();
	}

	/** Let it run again for this key. */
	forget(key: K): void {
		this.seen.delete(key);
	}

	reset(): void {
		this.seen.clear();
	}
}
