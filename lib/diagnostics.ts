/** One line for the controller log about how the relay is set up. */
export interface Diagnostic {
	readonly level: "info" | "warn";
	readonly text: string;
}

export type DiagnosticWriter = (diagnostic: Diagnostic) => void;

/** What went wrong, with where: the stack of an error, and anything else as text. */
export const stackOf = (err: unknown): string => (err as {stack?: string} | null)?.stack ?? String(err);
