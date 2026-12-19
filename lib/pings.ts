import type {ChatKind} from "../index.js";

// Hosts already escape chat for Discord. Match only the escaped GPS brackets and
// keep the surface's existing escapes intact, including on older hosts.
// Consume doubled opening brackets first so a literal [[gps=...] stays text.
const GPS = /(?:\\\[){2}|\\\[gps=([^[\]\r\n]*)\\\]/g;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const planets = new Set(["nauvis", "vulcanus", "fulgora", "gleba", "aquilo"]);

function coordinate(text: string) {
	if (!DECIMAL.test(text) || Math.abs(Number(text)) > 1_000_000) { return null; }
	// Preserve the original precision without coercing the displayed value to a float.
	return /^-0*(?:\.0+)?$/.test(text) ? "0" : text;
}

/** A GPS tag is display text, never a URL or a lookup against a live map. */
export function discordContent({kind, message}: {kind: ChatKind; message: string}, pingCoordinates: boolean) {
	if (!pingCoordinates || kind !== "CHAT" || !message.includes("\\[gps=")) { return message; }
	// The player name is a code span. Only change what follows it.
	const author = /^\*\*`[^`]*`\*\*: /.exec(message)?.[0] ?? "";
	const text = message.slice(author.length);
	let previousEnd = -1;
	return author + text.replace(GPS, (tag, body: string | undefined, offset: number) => {
		if (!body) { return tag; }
		const parts = body.split(",").map(part => part.trim());
		if (parts.length < 2 || parts.length > 3 || parts[2] === "") { return tag; }
		const x = coordinate(parts[0]);
		const y = coordinate(parts[1]);
		if (x === null || y === null) { return tag; }
		const surface = parts[2] ?? "";
		const label = planets.has(surface) ? surface[0].toUpperCase() + surface.slice(1) : surface;
		const pin = offset === previousEnd ? " 📍" : "📍";
		previousEnd = offset + tag.length;
		const location = `(${x}, ${y})`;
		return label ? `${pin} ${label} ${location}` : `${pin} ${location}`;
	});
}
