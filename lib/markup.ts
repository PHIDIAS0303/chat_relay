/* The inline formatting Discord applies to a message, for showing a line the way Discord will. */

export type MarkupStyle = "bold" | "italic" | "underline" | "strike" | "spoiler";

/**
 * The ways Discord writes a time: `t` 14:32, `T` 14:32:05, `d` 09/12/2026, `D` December 9, 2026,
 * `f` December 9, 2026 at 14:32, `F` the same with the weekday, `s` 09/12/2026, 14:32, `S` the
 * same with seconds, and `R` 5 minutes ago. Each reader sees it in their own time zone and language.
 */
export const TIMESTAMP_STYLES = ["t", "T", "d", "D", "f", "F", "s", "S", "R"] as const;
export type TimestampStyle = (typeof TIMESTAMP_STYLES)[number];

/** How Discord writes a timestamp that names no style. */
const DISCORD_DEFAULT_STYLE: TimestampStyle = "f";

/** A moment the way Discord takes it in a message. `seconds` are whole seconds since 1970. */
export function discordTimestamp(seconds: number, style: TimestampStyle): string {
	return `<t:${Math.trunc(seconds)}:${style}>`;
}

// The characters Discord reads as formatting, as the start of a masked link `[text](address)`,
// or as the start of a mention or a timestamp `<...>`. With a backslash before it, each is shown
// as it was typed.
const TYPED_MARK = /[\\*_~`|[\]<>]/g;

// A link as it is typed: the characters an address may hold, without the ones above.
const LINK = /https?:\/\/[A-Za-z0-9\-._~:/?#@!$&'()+,;=%]+/g;
// A custom Discord emoji. Nothing else fits this form, so it cannot be a mention or a link.
const LINK_OR_EMOJI = new RegExp(`${LINK.source}|<a?:[A-Za-z0-9_]{2,32}:\\d{17,20}>`, "g");

// What makes a heading, small text or a list when it starts a line. A star is already a typed mark.
// The space after it can come from the wording around the text.
const LINE_MARK = /^(\s*)(?:(?=(?:#{1,3}|-#?)(?:\s|$))|(\d+)(?=\.(?:\s|$)))/;

/** Keep typed text from starting a heading or a list. Text that has this already stays the same. */
export const escapeLineStart = (text: string) => text.replace(LINE_MARK, "$1$2\\");

function escapeExcept(kept: RegExp, text: string): string {
	let escaped = "";
	let end = 0;

	for (const match of text.matchAll(kept)) {
		escaped += text.slice(end, match.index).replace(TYPED_MARK, "\\$&") + match[0];
		end = match.index + match[0].length;
	}

	return escapeLineStart(escaped + text.slice(end).replace(TYPED_MARK, "\\$&"));
}

/**
 * Text somebody typed, written so that Discord shows it as typed: nothing in it is formatting, a
 * masked link or a mention. A link keeps its characters, so it still leads where it was typed to.
 */
export const escapeMarkup = (text: string) => escapeExcept(LINK, text);

// Only link syntax written literally by the admin is trusted. Split it with a temporary separator that plugin
// definitions and values cannot supply. Check all other links after substitution and bold unwrapping.
export const keepAdminLinks = (text: string) => text.replace(/:\/\/|www(?=\.)|\.gg|\/invite|\]\(/gi,
	part => `${part.slice(0, -1)}\0${part.slice(-1)}`);

export const withoutLinks = (text: string) => text.replace(
	/(\\.|`[^`]*`)|(?<=:\/)(?=\/)|(?<=www)(?=\.)|(?=\.gg)|(?=\/invite)|(?<=\])(?=\()/gi,
	(_match, kept?: string) => kept ?? "\\",
).replaceAll("\0", "");

export const pluginText = (value: string) => escapeMarkup(value).replaceAll("@", "@\u200b");

/** The same for a name that an admin gave a server. It can also have custom Discord emojis. */
export const escapeServerName = (text: string) => escapeExcept(LINK_OR_EMOJI, text);

export type Markup =
	| string
	| {readonly style: "code", readonly text: string}
	| {readonly style: "timestamp", readonly seconds: number, readonly format: TimestampStyle}
	| {readonly style: MarkupStyle, readonly children: readonly Markup[]};

// Code first: nothing inside it is formatting, and a timestamp there stays as typed. The
// two-character marks come before the one-character ones they start with. An underscore inside a word is not a mark, so
// `{instance_name}` and `snake_case_words` stay as typed, as they do in Discord.
// A whole notice in italics can start with a bold player name or status.
const ITALIC_WITH_BOLD = /\*{3}[^*]+\*{2}[^*]*\*(?!\*)/;
const MARKS = [
	"`[^`]+`",
	`<t:-?\\d{1,13}(?::[${TIMESTAMP_STYLES.join("")}])?>`,
	ITALIC_WITH_BOLD.source,
	// Four stars between adjacent bold spans close one and open the next. Three can close nested italics.
	"\\*\\*[^]+?\\*\\*(?!\\*(?!\\*))",
	"__[^]+?__",
	"~~[^]+?~~",
	"\\|\\|[^]+?\\|\\|",
	"\\*[^*\\s](?:[^*]*[^*\\s])?\\*",
	"(?<![A-Za-z0-9_])_[^_\\s](?:[^_]*[^_\\s])?_(?![A-Za-z0-9_])",
];
const SPANS = new RegExp(`(${MARKS.join("|")})`);
const ESCAPED_MARK = new RegExp(`\\\\(${TYPED_MARK.source}|[#./(-])`, "g");
const TIMESTAMP = /^<t:(-?\d+)(?::(.))?>$/;

const PAIRED: readonly (readonly [string, MarkupStyle])[] = [
	["**", "bold"], ["__", "underline"], ["~~", "strike"], ["||", "spoiler"],
];

type Annotate = (text: string, start: number) => string;
type Emphasis = (from: number, to: number, width: number) => void;

function span(part: string, annotate: Annotate | undefined, start: number, emphasis?: Emphasis): Markup {
	if (part.startsWith("`")) {
		const text = part.slice(1, -1);
		return {style: "code", text: annotate ? annotate(text, start + 1) : text};
	}

	const timestamp = TIMESTAMP.exec(part);
	if (timestamp) {
		const format = (timestamp[2] ?? DISCORD_DEFAULT_STYLE) as TimestampStyle;
		return {style: "timestamp", seconds: Number(timestamp[1]), format};
	}

	function wrap(style: MarkupStyle, width: number) {
		const children = parseMarkup(part.slice(width, -width), annotate, start + width, emphasis);
		if (style === "bold" || style === "italic") { emphasis?.(start + width, start + part.length - width, width); }
		return {style, children};
	}

	if (part.startsWith("***") && ITALIC_WITH_BOLD.test(part)) { return wrap("italic", 1); }
	for (const [mark, style] of PAIRED) {
		if (part.startsWith(mark)) { return wrap(style, mark.length); }
	}
	return wrap("italic", 1);
}

/** Split a line into plain text and formatted spans. Report emphasis from the inside out, never inside code. */
export function parseMarkup(text: string, annotate?: Annotate, offset = 0, emphasis?: Emphasis): Markup[] {
	const nodes: Markup[] = [];

	// Mask escaped marks without changing offsets. Decode only plain text, never code or the outer template.
	let start = 0;
	// Underscores in a shortcode or a code span cannot close an outer italic span.
	const masked = text.replace(ESCAPED_MARK, "..")
		.replace(/`[^`]+`/g, code => code.replace(/_/g, "."))
		.replace(/(?<=[A-Za-z0-9])_(?=[A-Za-z0-9])/g, ".");
	masked.split(SPANS).forEach((piece, index) => {
		const part = text.slice(start, start + piece.length);
		// Keep preview boundaries out of the syntax match, even for adjacent formatted spans.
		if (index % 2) {
			nodes.push(span(part, annotate, offset + start, emphasis));
		} else {
			const plain = annotate ? annotate(part, offset + start) : part;
			if (plain) { nodes.push(plain.replace(ESCAPED_MARK, "$1")); }
		}
		start += piece.length;
	});
	return nodes;
}
