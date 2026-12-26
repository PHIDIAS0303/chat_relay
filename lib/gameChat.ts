import {DEFAULT_GAME_PREFIX, sanitiseForFactorio} from "../index.js";

export const MAX_PREFIX_LENGTH = 10;

/** Keep one space after a word until we know whether the caret is at the end of the label. */
export function normalizePrefixStart(text: string) {
	return text.trimStart().replace(/ +/g, " ");
}

/** A cleared Clusterio string is null. Older controllers have no field at all (docs/compatibility.md). */
export function validateGamePrefix(raw: unknown = DEFAULT_GAME_PREFIX) {
	const text = typeof raw === "string" ? normalizePrefixStart(raw).trimEnd() : "";
	let problem: string | undefined;
	if (Array.from(text).length > MAX_PREFIX_LENGTH) {
		problem = `Use at most ${MAX_PREFIX_LENGTH} characters.`;
	} else if (raw !== null && (typeof raw !== "string" || /[\r\n\u2028\u2029]/.test(raw)
		|| sanitiseForFactorio(text) !== text || /\[[^\]]*$/.test(text))) {
		problem = "Use a single line of plain text with closed brackets and no Factorio tags.";
	}
	return {effective: problem ? DEFAULT_GAME_PREFIX : text, problem};
}

// The server's own lines start with `<server>`. Without a prefix, a name must not start with a word in `<>`, also not
// after signs that can look blank. Three of those count as letters.
const LIKE_SERVER = /^(?:[^\p{L}\p{N}]|[\u115f\u1160\u3164])*<\s*(?=[^<>]*>)/u;

/** Shared by the preview and the instance. Sanitize at the point of printing, regardless of the sender. */
export function gameChatLine(prefix: string | null, author: string, message: string) {
	const body = sanitiseForFactorio(message);
	if (!body) { return null; }

	// NFKC can expose tag syntax. An unfinished tag must not consume text from the message.
	const clean = sanitiseForFactorio(author.normalize("NFKC"), 40).replace(/\[[^\]]*=[^\]]*$/, "").trimEnd();
	const {effective} = validateGamePrefix(prefix);
	const name = effective ? clean : clean.replace(LIKE_SERVER, "");
	const line = `${name || "Discord user"}: ${body}`;
	return effective ? `${effective} ${line}` : line;
}
