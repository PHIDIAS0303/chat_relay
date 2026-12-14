import {DEFAULT_TEMPLATE} from "../index.js";
import {
	BOTH_PREFIX, CLOCK_PREFIX, isPlaceholder, PLACEHOLDER, validateTemplate, WHOLE_PLACEHOLDER,
} from "./messages.js";

export const FIELDS = ["{content}", "{instance_name}"];

export type ClockMode = "off" | "datetime" | "utctime" | "both";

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
	let mode: ClockMode = "off";
	if (fields.length === 2) { mode = "both"; }
	if (fields.length === 1) { mode = sourceOf(fields[0][2]); }

	function token(source: Source, paired: boolean) {
		const current = fields.find(match => sourceOf(match[2]) === source);
		const style = current?.[3] ?? (fields.length === 1 ? fields[0][3] : undefined);
		// Relative time has no time zone. In a pair keep UTC absolute.
		if (paired && source === "utctime" && style === "R") { return "{utctime}"; }
		return `{${source}${style ? `:${style}` : ""}}`;
	}

	function change(next: ClockMode) {
		if (custom || mode === next) { return text; }
		if (next === "off") { return body; }
		const base = body.trim() ? body : DEFAULT_TEMPLATE;
		if (next === "both") { return `${token("utctime", true)} UTC - ${token("datetime", true)}\n${base}`; }
		return `${token(next, false)} - ${base}`;
	}

	function insert(word: string, clock: string) {
		if (mode === "both" && word.endsWith(":R}")) {
			word = "{datetime:R}";
			clock = "datetime";
		}
		const target = clocks.find(match => sourceOf(match[2]) === sourceOf(clock));
		if (target && (mode === "both" || custom)) {
			const next = text.slice(0, target.index) + word + text.slice(target.index + target[0].length);
			return {next, caret: target.index + word.length};
		}
		const head = `${word} - `;
		return {next: head + (body.trim() ? body : DEFAULT_TEMPLATE), caret: head.length};
	}
	return {mode, custom, change, insert};
}

export function analyzeTemplate(raw: string) {
	const validation = validateTemplate(raw);
	const {text} = validation;
	const repeated = FIELDS.filter(word => text.indexOf(word) !== text.lastIndexOf(word));
	const unknown = [...new Set(text.match(/\{\w*(?::[^{}]*)?\}/g) ?? [])].filter(word => !isPlaceholder(word));
	return {...validation, repeated, unknown, clocks: templateClocks(text)};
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

/** Accept a bold placeholder pasted from Markdown with the first star of each pair escaped. */
export function normalizeBold(text: string): string {
	return text.replace(/\\\*\*(\{\w+(?::\w)?\})\\\*\*/g, (match, word: string) => (
		isPlaceholder(word) ? `**${word}**` : match
	));
}
