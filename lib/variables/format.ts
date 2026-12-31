import {emojiText, type EmojiLookup} from "../items.js";
import {escapeMarkup, escapeServerName, pluginText, TIMESTAMP_STYLES, type TimestampStyle} from "../markup.js";
import {formatCount} from "../outbound.js";
import {clockText, DEFAULT_TIMESTAMP_STYLE} from "./clocks.js";
import {boldContent, emptyStyleWidth, inCode} from "./spans.js";
import type {Formatters, Resolved, VariableKind, VariableResolver, VariableUse} from "./types.js";

const fragment = Symbol("relay fragment");
export type Fragment = {
	readonly [fragment]: true, readonly text: string, readonly code: string, readonly strip?: boolean,
};

// Only relay-owned markup reaches this constructor. Raw variable values go through the formatters below.
function formatted(text: string, code = text): Fragment {
	return Object.freeze({[fragment]: true as const, text, code});
}

/** Already processed host or relay output. A plugin's outer code span owns its backticks. */
export function sentence(text: string, strip = false): Fragment {
	return strip ? Object.freeze({...formatted(text, text.replace(/\\?`/g, "") || " "), strip}) : formatted(text);
}

const codeText = (text: string) => text.replace(/`/g, "") || " ";

const customEmoji = /<a?:[A-Za-z0-9_]{2,32}:\d{1,20}>/;
const iconPrefix = new RegExp(`${customEmoji.source} `, "g");
const verifiedIcon = new RegExp(`^${customEmoji.source}$`);

/** Drop relay icons before unescaping so a tag typed by a player stays literal in code. */
export function processedChat(text: string) {
	return formatted(text, codeText(text.replace(iconPrefix, "").replace(/\\(.)/g, "$1")));
}

/** A composed phrase can contain inline code and also be used inside a code span. */
export function phrase(...parts: readonly Fragment[]): Fragment {
	return formatted(parts.map(part => part.text).join(""), parts.map(part => part.code).join(""));
}

export const plainText = (value: string) => formatted(escapeMarkup(value), codeText(value));
export function inlineCode(value: string) {
	const code = value.replace(/[`\r\n]/g, "") || " ";
	return formatted(`\`${code}\``, code);
}

function select(value: Fragment, use: VariableUse) {
	if (use.inCode) { return formatted(value.code || " "); }
	return use.bold ? formatted(boldContent(value.text)) : value;
}

export function formatters(lookup?: EmojiLookup): Formatters {
	return {
		text: (value, info, use) => select(plainText(value), use),
		serverName: (value, info, use) => select(formatted(escapeServerName(value), codeText(value)), use),
		inlineCode: (value, info, use) => select(inlineCode(value), use),
		number: (value, info) => formatted(info.grouping ? formatCount.format(value) : String(value)),
		timestamp: (value, info, use) => formatted(clockText(
			value, info.clock === "utc" ? "utctime" : "datetime", use.style ?? DEFAULT_TIMESTAMP_STYLE,
		)),
		pluginLabel: ({label, ref, icon: verified}, info, use) => {
			if (use.inCode) { return formatted(codeText(label)); }
			let icon = verified && verifiedIcon.test(verified) ? verified : "";
			if (lookup && ref) {
				try { icon = emojiText(lookup(ref.category, ref.id)); } catch { /* Keep the label. */ }
			}
			return formatted((icon ? `${icon} ` : "") + pluginText(label));
		},
		fragment: (value, info, use) => select(value, use),
	};
}

function substitute<K extends VariableKind>(
	field: Resolved<K>, use: VariableUse, table: Formatters, literal: string,
): string | undefined {
	if (field.value === null) { return use.inCode ? " " : ""; }
	if (field.value === undefined) {
		return {
			original: undefined, literal, blank: use.inCode ? " " : "", unknownText: "Unknown",
		}[field.missing];
	}
	return table[field.kind](field.value, field, use).text;
}

const variable = "[a-z][a-z0-9_]{0,63}";
const styles = TIMESTAMP_STYLES.join("");
const token = new RegExp(String.raw`\{(${variable}(?:\.${variable})?)(?::([${styles}]))?\}`, "g");

/** One pass over a prepared frame. Undefined asks the caller to use the original sentence in the layout. */
export function formatFrame(
	template: string, resolver: VariableResolver, table: Formatters,
	position?: (field: Resolved, offset: number) => void,
): Fragment | undefined {
	let text = "";
	let last = 0;
	for (const match of template.matchAll(token)) {
		const [word, name, style] = match;
		if (style && resolver.describe(name)?.kind !== "timestamp") { continue; }
		const field = resolver.resolve(name);
		if (!field) { continue; }
		const end = match.index + word.length;
		const part = field.kind === "fragment" ? field.value : undefined;
		const code = inCode(template, match.index, part?.strip || part?.text === "");
		const bold = Boolean(part && (!code || part.strip)
			&& match.index >= last + 2
			&& template.startsWith("**", match.index - 2) && template.startsWith("**", end));
		const use = {bold, inCode: code, style: style as TimestampStyle | undefined};
		const replacement = substitute(field, use, table, word);
		if (replacement === undefined) { return; }
		let trim = bold ? 2 : 0;
		if (replacement === "" && !code) { trim = emptyStyleWidth(template, match.index, end); }
		text += template.slice(last, match.index - trim);
		position?.(field, text.length);
		text += replacement;
		last = end + trim;
	}
	return formatted(text + template.slice(last));
}
