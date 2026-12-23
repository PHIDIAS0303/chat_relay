import type {ReactNode} from "react";
import {Typography} from "antd";
import {parseMarkup, type Markup, type TimestampStyle} from "../lib/markup.js";
import {DATE_FORMATS} from "../lib/messages.js";

const {Text} = Typography;

// The longest unit that fits is the one a relative time is written in.
const RELATIVE_UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
	["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1],
];

/** A time the way Discord writes it for whoever is looking at this page: their time zone, their language. */
export function timestampText(seconds: number, format: TimestampStyle): string {
	// A number that is no date, such as one too large for one, is shown the way Discord shows
	// it. Formatting it would throw, and take the whole page with it.
	if (Number.isNaN(new Date(seconds * 1000).getTime())) { return "Invalid date"; }

	if (format !== "R") { return new Intl.DateTimeFormat(undefined, DATE_FORMATS[format]).format(seconds * 1000); }

	const ahead = seconds - Math.floor(Date.now() / 1000);
	const [unit, length] = RELATIVE_UNITS.find(([, size]) => Math.abs(ahead) >= size) ?? ["second", 1];
	return new Intl.RelativeTimeFormat(undefined, {numeric: "auto"}).format(Math.trunc(ahead / length), unit);
}

type Highlight = {marker: string, inside: boolean};

function parts(text: string, light?: Highlight) {
	if (!light) { return text; }
	return text.split(light.marker).map((value, index) => {
		if (index) { light.inside = !light.inside; }
		return value && light.inside ? <mark key={index}>{value}</mark> : value;
	});
}

function show(nodes: readonly Markup[], light?: Highlight): ReactNode[] {
	return nodes.map((node, index) => {
		if (typeof node === "string") { return parts(node, light); }
		if (node.style === "code") { return <Text code key={index}>{parts(node.text, light)}</Text>; }
		if (node.style === "timestamp") {
			return <span key={index} className="cr-timestamp" title={timestampText(node.seconds, "F")}>
				{parts(timestampText(node.seconds, node.format), light)}
			</span>;
		}

		const children = show(node.children, light);
		switch (node.style) {
			case "bold": return <strong key={index}>{children}</strong>;
			case "italic": return <em key={index}>{children}</em>;
			case "underline": return <u key={index}>{children}</u>;
			case "strike": return <s key={index}>{children}</s>;
			case "spoiler": return <span key={index} className="cr-spoiler">{children}</span>;
			// Every style is named above: a new one does not compile until it is named here.
			default: return node satisfies never;
		}
	});
}

/** A line the way Discord shows it: bold, italic, underline, strikethrough, code, spoilers and times. */
export function DiscordLine({text, marker}: {text: string, marker?: string}) {
	if (!marker) { return <>{show(parseMarkup(text))}</>; }
	// Parse the original Markdown. Insert boundaries only in the resulting text and code spans.
	const chunks = text.split(marker);
	let offset = 0;
	const edges = chunks.slice(0, -1).map(chunk => (offset += chunk.length));
	let index = 0;
	const nodes = parseMarkup(chunks.join(""), (part, start) => {
		let result = "";
		let at = 0;
		while (index < edges.length && edges[index] <= start + part.length) {
			const end = Math.max(0, edges[index] - start);
			index += 1;
			result += part.slice(at, end) + marker;
			at = end;
		}
		return result + part.slice(at);
	});
	return <>{show(nodes, {marker, inside: false})}</>;
}
