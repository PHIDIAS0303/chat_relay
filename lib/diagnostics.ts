/** One line for the controller log about how the relay is set up. */
export interface Diagnostic {
	readonly level: "verbose" | "warn";
	readonly text: string;
}

export type DiagnosticWriter = (diagnostic: Diagnostic) => void;

/** What went wrong, with where: the stack of an error, and anything else as text. */
export const stackOf = (err: unknown): string => (err as {stack?: string} | null)?.stack ?? String(err);

const REASON_LIMIT = 300;

function errorText(err: unknown): string {
	if (!(err instanceof Error)) { return String(err); }
	// A connection refused on every address has only a code.
	return err.message || ("code" in err ? String(err.code) : err.name);
}

/** Why something failed, to end a log line with. The text can be foreign, so it is kept short and on one line. */
export function reasonOf(err: unknown): string {
	try {
		const cause = err instanceof Error ? err.cause : undefined;
		const text = cause ? `${errorText(err)} (${errorText(cause)})` : errorText(err);
		// Bound the work before cleaning foreign text, even if it consists mostly of whitespace.
		const prefix = text.slice(0, 2 * (REASON_LIMIT + 1)).replace(/[\uD800-\uDBFF]$/, "");
		const chars = [...prefix.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim()];
		const truncated = prefix.length < text.length || chars.length > REASON_LIMIT;
		return chars.slice(0, REASON_LIMIT).join("") + (truncated ? "…" : "");
	} catch {
		return "unknown error";
	}
}

/**
 * What broke a request on its way, such as ECONNREFUSED or timeout, or an empty text. For a request whose error
 * message may hold an address or what was sent.
 */
export function networkCode(err: unknown): string {
	try {
		const cause = err instanceof Error ? err.cause : undefined;
		const source = cause instanceof Error ? cause : err;
		if (!(source instanceof Error)) { return ""; }
		if (source.name === "AbortError" || source.name === "TimeoutError") { return "timeout"; }
		const code = "code" in source ? source.code : undefined;
		return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? code : "";
	} catch {
		return "";
	}
}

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

/** Writes what is wrong per key when it changes. For a timer that keeps failing in the same way. */
export class ChangedText<K> {
	private readonly last = new Map<K, string>();

	constructor(private readonly write: (text: string) => void) {}

	report(key: K, text: string): void {
		if (this.last.get(key) === text) { return; }

		this.last.set(key, text);
		this.write(text);
	}

	/** It works again, so the next failure is news. */
	forget(key: K): void {
		this.last.delete(key);
	}
}
