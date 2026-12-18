import {DEFAULT_GAME_PREFIX, sanitiseForFactorio} from "../index.js";

export const MAX_PREFIX_LENGTH = 24;

/** A cleared Clusterio string is null. Older configurations have no field at all. */
export function validateGamePrefix(raw: unknown = DEFAULT_GAME_PREFIX) {
	const text = typeof raw === "string" ? raw.trim().replace(/ +/g, " ") : "";
	let problem: string | undefined;
	if (Array.from(text).length > MAX_PREFIX_LENGTH) {
		problem = `Use at most ${MAX_PREFIX_LENGTH} characters.`;
	} else if (raw !== null && (typeof raw !== "string" || /[\r\n\u2028\u2029]/.test(raw)
		|| sanitiseForFactorio(text) !== text || /\[[^\]]*$/.test(text))) {
		problem = "Use a single line of plain text with closed brackets and no Factorio tags.";
	}
	return {effective: problem ? DEFAULT_GAME_PREFIX : text, problem};
}

/** The preview and the game use the same spacing, including when the label is hidden. */
export function gameChatLine(prefix: string | null, author: string, message: string) {
	const {effective} = validateGamePrefix(prefix);
	const line = `${author}: ${message}`;
	return effective ? `${effective} ${line}` : line;
}
