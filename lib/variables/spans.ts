import {parseMarkup} from "../markup.js";

/**
 * Discord shows a backslash inside a code span, so nothing is escaped there. A backtick would end it. The message can
 * hold one, so code boundaries from `{content}` onward are uncertain unless the body is empty or strips backticks.
 */
export function inCode(template: string, at: number, contentSafeInCode = false) {
	const unescaped = (text: string) => text.replace(/\\[^]/g, "");
	const before = unescaped(template.slice(0, at)).split("`");
	const after = unescaped(template.slice(at)).split("`");
	const spans = [...before.filter((_text, index) => index % 2), after[0]];
	return before.length % 2 === 0 && after.length > 1
		&& (contentSafeInCode || !spans.some(text => text.includes("{content}")));
}

export function boldContent(content: string) {
	if (!content) { return ""; }
	// A body may emphasize more than the opening player name. Leave literal stars alone.
	const unwrapped = content.replace(/\\.|`[^`]*`|\*\*/g, mark => (mark === "**" ? "" : mark));
	return `**${unwrapped}**`;
}

/** Use the preview's spans so a blank field cannot consume a neighbouring word's formatting. */
export function emptyStyleWidth(text: string, from: number, to: number) {
	let width = 0;
	parseMarkup(text, undefined, 0, (start, end, size) => {
		if (start === from - width && end === to + width) { width += size; }
	});
	return width;
}
