import {BASE_FIELDS, isBaseVariable} from "./baseVariables.js";
import {EVENT_PLACEHOLDERS, TEMPLATES, type TemplateKind} from "./templates.js";
import {DEFAULT_TEMPLATE} from "../index.js";
import {
	BOTH_PREFIX, CLOCK_PREFIX, isPlaceholder, PLACEHOLDER, validateTemplate, WHOLE_PLACEHOLDER,
} from "./messages.js";

export const FIELDS = BASE_FIELDS.map(name => `{${name}}`);

export type ClockMode = "off" | "datetime" | "utctime";

type Source = "datetime" | "utctime";

function sourceOf(name: string): Source {
	return name === "datetime" ? "datetime" : "utctime";
}

/** Both toolbar presets and individual style buttons edit this same prefix. */
export function templateClocks(text: string) {
	const prefix = BOTH_PREFIX.exec(text)?.[0] ?? CLOCK_PREFIX.exec(text)?.[0] ?? "";
	const clocks = [...text.matchAll(PLACEHOLDER)].filter(match => match[2]);
	const fields = clocks.filter(match => match.index < prefix.length);
	const body = text.slice(prefix.length);
	const custom = clocks.length !== fields.length;
	// A saved two-clock prefix can still be edited or replaced, but has no preset. See docs/compatibility.md.
	const pair = fields.length === 2;
	let mode: ClockMode | undefined = "off";
	if (fields.length) { mode = pair ? undefined : sourceOf(fields[0][2]); }

	function change(next: ClockMode) {
		if (custom || mode === next) { return text; }
		if (next === "off") { return body; }
		const base = body.trim() ? body : DEFAULT_TEMPLATE;
		const field = pair ? fields.find(match => sourceOf(match[2]) === next) : fields[0];
		const style = field?.[3];
		return `{${next}${style ? `:${style}` : ""}} - ${base}`;
	}

	function insert(word: string, clock: string) {
		if (pair && word.endsWith(":R}")) {
			word = "{datetime:R}";
			clock = "datetime";
		}
		const target = clocks.find(match => sourceOf(match[2]) === sourceOf(clock));
		if (target && (pair || custom)) {
			const next = text.slice(0, target.index) + word + text.slice(target.index + target[0].length);
			return {next, caret: target.index + word.length};
		}
		const head = `${word} - `;
		return {next: head + (body.trim() ? body : DEFAULT_TEMPLATE), caret: head.length};
	}
	return {mode, custom, change, insert};
}

export function analyzeTemplate(raw: string, kind?: TemplateKind) {
	const validation = validateTemplate(raw, kind);
	const {text} = validation;
	const extra = kind ? TEMPLATES[kind].placeholders : [];
	const fields = [...extra.map(name => `{${name}}`), ...FIELDS];
	const repeated = fields.filter(word => text.indexOf(word) !== text.lastIndexOf(word));
	const unknown = [...new Set(text.match(/\{[\w.]*(?::[^{}]*)?\}/g) ?? [])].filter(word => (
		word.startsWith("{plugin.") || !isPlaceholder(word)
		|| (EVENT_PLACEHOLDERS.has(word.slice(1, -1)) && !fields.includes(word))
	));
	return {...validation, fields, repeated, unknown, clocks: templateClocks(text)};
}

/** Use the same field identity for highlighting, button state and removal. */
export function variableKey(word: string, plugin = false) {
	const key = word.slice(1, -1);
	if (/^(datetime|utctime|utc)(:|$)/.test(key)) {
		const clock = WHOLE_PLACEHOLDER.exec(word)?.[2];
		return clock === "utc" ? "utctime" : clock;
	}
	if (plugin && key.startsWith("plugin.") && !isBaseVariable(key.slice(7))) { return key.slice(7); }
	return key;
}

export function togglePlaceholder(text: string, word: string, start: number, end: number, plugin = false) {
	const key = variableKey(word, plugin);
	const matches = [...text.matchAll(/\{[\w.]+(?::\w)?\}/g)].filter(m => variableKey(m[0], plugin) === key);
	if (!matches.length) { return insertAtCursor(text, word, start, end); }
	let next = text;
	let caret = start;
	for (const match of matches.reverse()) {
		let from = match.index;
		let to = from + match[0].length;
		// Remove only wrappers that enclose this field alone, including the generated clock prefix.
		for (const [open, close] of [["`", "`"], ["**", "**"], ["_", "_"], ["[", "]"], ["(", ")"]]) {
			if (next.slice(0, from).endsWith(open) && next.startsWith(close, to)) {
				if (open === "_" && (/\w/.test(next[from - 2] ?? "") || /\w/.test(next[to + 1] ?? ""))) { continue; }
				from -= open.length;
				to += close.length;
			}
		}
		if (from === 0 && match[0].length === to && `${match[0]} - ` === CLOCK_PREFIX.exec(next)?.[0]) {
			to += 3;
		}
		if ((!from || next[from - 1] === " ") && next[to] === " ") { to += 1; }
		if (to === next.length && next[from - 1] === " ") { from -= 1; }
		next = next.slice(0, from) + next.slice(to);
		if (caret > from) { caret -= Math.min(caret, to) - from; }
	}
	return {next, caret};
}

/** A selected range is intentional. Otherwise, guard against duplicate fields and broken placeholders. */
export function insertPlaceholder(text: string, word: string, start: number, end: number) {
	if (start !== end) { return insertAtCursor(text, word, start, end); }
	const clock = WHOLE_PLACEHOLDER.exec(word)?.[2];
	if (clock) { return templateClocks(text).insert(word, clock); }

	// A repeated click goes to the existing field without overwriting any formatting around it.
	const spellings = isBaseVariable(word.slice(1, -1)) ? [word] : [word, word.replace("{", "{plugin.")];
	for (const spelling of spellings) {
		const existing = text.indexOf(spelling);
		if (existing >= 0) { return {next: text, caret: existing + spelling.length}; }
	}

	return insertAtCursor(text, word, start, end);
}

function insertAtCursor(text: string, word: string, start: number, end: number) {
	if (start !== end) {
		return {next: text.slice(0, start) + word + text.slice(end), caret: start + word.length};
	}
	// Don't split a token if the caret happens to be inside its braces.
	const token = [...text.matchAll(/\{[\w.]+(?::\w)?\}/g)].find(m => m.index < start && start < m.index + m[0].length);
	const at = token ? token.index + token[0].length : start;
	const left = text.slice(0, at);
	const right = text.slice(at);
	const before = /[\p{L}\p{N}\}\]\),;:]$/u.test(left) ? " " : "";
	const after = /^[\p{L}\p{N}\{\[\(]/u.test(right) ? " " : "";
	const inserted = left + before + word;
	return {next: inserted + after + right, caret: inserted.length};
}

/** Toggle the style of the content field without changing the source, time or surrounding words. */
export function styleContent(text: string, mark: "**" | "_") {
	const field = "{content}";
	// Match the preview's italic boundaries. Keep literal separators and underline intact.
	const token = /(?<![\\*])(\*{1,2})\{content\}\1(?!\*)|(?<![\\\w])_\{content\}_(?!\w)|\{content\}/g;
	return text.replace(token, (part, stars: string | undefined, at: number) => {
		const current = stars === "**" ? "**" : "_";
		if (part !== field && current === mark) { return field; }
		// Use stars where underscores would join a word or an existing underline.
		const adjacent = /\w/.test(text[at - 1] ?? "") || /\w/.test(text[at + part.length] ?? "");
		const wrap = mark === "_" && adjacent ? "*" : mark;
		return wrap + field + wrap;
	});
}

type Style = "**" | "_";
interface Mark { from: number; to: number; char: string; opens: boolean; closes: boolean }

// Escaped characters, code, placeholders and links are matched first, so nothing in them is a mark.
const TOKEN = /\\[^]|`[^`]*`|\{[\w.]+(?::\w)?\}|https?:\/\/\S*[^\s*_]|\*+|_+/g;

/** Toggle one complete code span. Never split a field or create a multi-backtick delimiter. */
export function inlineCode(text: string, start: number, end: number) {
	const range = text.slice(start, end);
	let from = start + range.length - range.trimStart().length;
	let to = Math.max(from, end - (range.length - range.trimEnd().length));
	for (const {0: token, index} of text.matchAll(/\\[`\\]|`[^`]*`|\{[\w.]+(?::\w)?\}/g)) {
		const after = index + token.length;
		if (token.startsWith("`") && index <= from && to <= after) {
			if (text[index - 1] === "`" || text[after] === "`") { return null; }
			const plain = token.slice(1, -1);
			return {text: text.slice(0, index) + plain + text.slice(after), caret: index + plain.length};
		}
		if (!token.startsWith("{")) { continue; }
		if (from === to && (index === from || from === after)) {
			from = index;
			to = after;
		}
		if (index < from && from < after) { from = index; }
		if (index < to && to < after) { to = after; }
	}
	const left = text.slice(0, from);
	const right = text.slice(to);
	const value = text.slice(from, to);
	const unescaped = left.replace(/\\[^]/g, "");
	if (/[`\r\n]/.test(value) || left.endsWith("`") || right.startsWith("`")
		|| unescaped.endsWith("\\") || value.replace(/\\[^]/g, "").endsWith("\\")
		|| unescaped.split("`").length % 2 === 0) {
		return null;
	}
	return {text: `${left}\`${value}\`${right}`, caret: value ? to + 2 : from + 1};
}

/** The marks of one style. `***` holds both a bold and an italic mark. */
function marksOf(text: string, style: Style) {
	const marks: Mark[] = [];
	for (const {0: run, index: from} of text.matchAll(TOKEN)) {
		const [char] = run;
		const to = from + run.length;
		const before = text[from - 1] ?? " ";
		const after = text[to] ?? " ";
		if (char === "_") {
			if (style !== "_" || run !== "_") { continue; }
			marks.push({from, to, char, opens: !/\w/.test(before) && /\S/.test(after),
				closes: /\S/.test(before) && !/\w/.test(after)});
		} else if (char === "*" && (style === "**" ? run.length > 1 : run.length % 2)) {
			const mark = {from, to, char, opens: /\S/.test(after), closes: /\S/.test(before)};
			// `**a****b**` closes one span and opens the next.
			if (style === "**" && run.length > 3) {
				marks.push({...mark, to: from + 2, opens: false}, {...mark, from: to - 2, closes: false});
			} else {
				marks.push(mark);
			}
		}
	}
	return marks;
}

function spansOf(text: string, style: Style) {
	const spans: {from: number, to: number, marks: [Mark, Mark]}[] = [];
	const open = new Map<string, Mark>();
	for (const mark of marksOf(text, style)) {
		const start = open.get(mark.char);
		if (start && mark.closes) {
			spans.push({from: start.from, to: mark.to, marks: [start, mark]});
			open.delete(mark.char);
		} else if (mark.opens) {
			// The nearest opening mark wins. An earlier one was a literal.
			open.set(mark.char, mark);
		}
	}
	return spans;
}

/** The marks to put around text, or null if a literal mark in it would end the style early. */
function wrapFor(text: string, style: Style, joined: boolean) {
	const literal = text.replace(/\\[^]|`[^`]*`|\{[\w.]+(?::\w)?\}/g, " ");
	if (style === "**") {
		const italics = spansOf(text, "_");
		const loose = (text.startsWith("*") && !italics.some(span => span.from === 0))
			|| (/(?<!\\)\*$/.test(text) && !italics.some(span => span.to === text.length));
		return loose || marksOf(text, style).length ? null : style;
	}
	// Discord ends an underscore span at any other underscore, and does not start one beside a word.
	if (!joined && !literal.includes("_")) { return style; }
	return marksOf(text, style).some(mark => mark.char === "*") ? null : "*";
}

/**
 * Style a range, or take the style off if the range is in one styled span. A span that the range
 * only touches is joined to it. Literal stars and underscores stay. Null if they make it impossible.
 */
export function styleText(text: string, style: Style, start = 0, end = text.length) {
	const range = text.slice(start, end);
	if (!range.trim()) { return {text, caret: end}; }
	let from = start + range.length - range.trimStart().length;
	let to = end - (range.length - range.trimEnd().length);
	// A double-click selects a variable without its braces. Marks there would break it.
	for (const {0: token, index} of text.matchAll(TOKEN)) {
		const tokenEnd = index + token.length;
		if (/^[*_]/.test(token)) { continue; }
		if (index < from && from < tokenEnd) { from = index; }
		if (index < to && to < tokenEnd) { to = tokenEnd; }
	}
	const remove = (marks: Mark[]) => {
		const at = new Set(marks.flatMap(mark => (style === "**" ? [mark.from, mark.from + 1] : [mark.from])));
		return (a: number, b: number) => [...text.slice(a, b).split("")].filter((_, i) => !at.has(a + i)).join("");
	};

	const spans = spansOf(text, style);
	// The range can include marks of the other style around the same words.
	const core = /^[*_]*([^]*?)[*_]*$/.exec(text.slice(from, to))!;
	const coreFrom = core[1] ? from + core[0].indexOf(core[1]) : from;
	const coreTo = core[1] ? coreFrom + core[1].length : to;
	const inside = spans.find(span => span.from <= coreFrom && coreTo <= span.to);
	if (inside) {
		const without = remove(inside.marks);
		return {text: without(0, text.length), caret: without(0, inside.to).length};
	}

	const touched = spans.filter(span => span.from < to && from < span.to);
	from = Math.min(from, ...touched.map(span => span.from));
	to = Math.max(to, ...touched.map(span => span.to));
	const bare = remove(touched.flatMap(span => span.marks))(from, to);
	const wrap = wrapFor(bare, style, /\w/.test(text[from - 1] ?? "") || /\w/.test(text[to] ?? ""));
	if (!wrap) { return null; }
	const styled = text.slice(0, from) + wrap + bare + wrap;
	return {text: styled + text.slice(to), caret: styled.length};
}

/** Accept a bold placeholder pasted from Markdown with the first star of each pair escaped. */
export function normalizeBold(text: string): string {
	return text.replace(/\\\*\*(\{\w+(?::\w)?\})\\\*\*/g, (match, word: string) => (
		isPlaceholder(word) ? `**${word}**` : match
	));
}
