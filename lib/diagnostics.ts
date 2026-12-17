/** One line for the controller log about how the relay is set up. */
export interface Diagnostic {
	readonly level: "info" | "warn";
	readonly text: string;
}
