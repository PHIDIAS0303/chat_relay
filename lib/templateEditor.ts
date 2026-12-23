import {EVENT_PLACEHOLDERS, TEMPLATES, type TemplateKind} from "./templates.js";
import {DEFAULT_TEMPLATE} from "../index.js";
import {
	BOTH_PREFIX, CLOCK_PREFIX, INSTANCE_FIELDS, isPlaceholder, PLACEHOLDER, validateTemplate, WHOLE_PLACEHOLDER,
} from "./messages.js";

export const FIELDS = ["{content}", "{instance_name}", "{host_name}", ...INSTANCE_FIELDS.map(name => `{${name}}`)];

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

/** A selected range is intentional. Otherwise, guard against duplicate fields and broken placeholders. */
export function insertPlaceholder(text: string, word: string, start: number, end: number) {
	if (start !== end) {
		return {next: text.slice(0, start) + word + text.slice(end), caret: start + word.length};
	}
	const clock = WHOLE_PLACEHOLDER.exec(word)?.[2];
	if (clock) { return templateClocks(text).insert(word, clock); }

	// A repeated click goes to the existing field without overwriting any formatting around it.
	const existing = text.indexOf(word);
	if (existing >= 0) { return {next: text, caret: existing + word.length}; }

	// Don't split a token if the caret happens to be inside its braces.
	const token = [...text.matchAll(PLACEHOLDER)].find(m => m.index < start && start < m.index + m[0].length);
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

// Escaped characters and code spans are matched so that the marks inside them stay as typed.
const TEXT_MARK = /\\[^]|`[^`]*`|\*+|(?<!\w)_(?!_)|(?<!_)_(?!\w)/g;

/** How much of a run of marks belongs to this style. `***` is both bold and italic. */
function markLength(run: string, mark: "**" | "_") {
	if (run === "_") { return mark === "_" ? 1 : 0; }
	if (!run.startsWith("*")) { return 0; }
	return mark === "_" ? run.length % 2 : run.length - run.length % 2;
}

/**
 * Style text as one span, or take the style off when it already is one. The same style on a part of
 * it is dropped, because Discord would close the new span there. `joined` is text next to a word.
 */
export function styleText(text: string, mark: "**" | "_", joined = false) {
	const [, before, body, after] = /^(\s*)([^]*?)(\s*)$/.exec(text)!;
	if (!body) { return text; }
	const marks = [...body.matchAll(TEXT_MARK)].filter(([run]) => markLength(run, mark));
	const [first, last] = marks;
	const styled = marks.length === 2 && first.index === 0 && last.index + last[0].length === body.length
		&& first[0][0] === last[0][0];
	const bare = body.replace(TEXT_MARK, run => run.slice(markLength(run, mark)));
	// Use stars where underscores would join a word or an existing underline.
	const wrap = mark === "_" && (joined || /^_|_$/.test(bare)) ? "*" : mark;
	return before + (styled ? bare : wrap + bare + wrap) + after;
}

/** Accept a bold placeholder pasted from Markdown with the first star of each pair escaped. */
export function normalizeBold(text: string): string {
	return text.replace(/\\\*\*(\{\w+(?::\w)?\})\\\*\*/g, (match, word: string) => (
		isPlaceholder(word) ? `**${word}**` : match
	));
}
