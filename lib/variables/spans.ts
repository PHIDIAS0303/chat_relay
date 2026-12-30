/**
 * Discord shows a backslash inside a code span, so nothing is escaped there. A backtick would end it. The message can
 * hold one, so from a span with `{content}` on, nobody knows where code ends and values are escaped all the same.
 */
export function inCode(template: string, at: number, stripInnerCode = false) {
	const unescaped = (text: string) => text.replace(/\\[^]/g, "");
	const before = unescaped(template.slice(0, at)).split("`");
	const after = unescaped(template.slice(at)).split("`");
	const spans = [...before.filter((_text, index) => index % 2), after[0]];
	return before.length % 2 === 0 && after.length > 1
		&& (stripInnerCode || !spans.some(text => text.includes("{content}")));
}

export function boldContent(content: string) {
	// A body may emphasize more than the opening player name. Leave literal stars alone.
	const unwrapped = content.replace(/\\.|`[^`]*`|\*\*/g, mark => (mark === "**" ? "" : mark));
	return `**${unwrapped}**`;
}
