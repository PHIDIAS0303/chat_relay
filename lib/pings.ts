import type {ChatKind} from "../index.js";

// Hosts already escape chat for Discord. Match only the escaped GPS brackets and
// keep the surface's existing escapes intact, including on older hosts.
const GPS = /\\\[gps=([^[\]\r\n]*)\\\]/g;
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
	return author + text.replace(GPS, (tag, body: string) => {
		const parts = body.split(",").map(part => part.trim());
		if (parts.length !== 2 && parts.length !== 3) { return tag; }
		const x = coordinate(parts[0]);
		const y = coordinate(parts[1]);
		if (x === null || y === null) { return tag; }
		const location = `(${x}, ${y})`;
		if (parts.length === 2) { return `📍 ${location}`; }
		const surface = parts[2];
		if (!surface) { return tag; }
		const label = planets.has(surface) ? surface[0].toUpperCase() + surface.slice(1) : surface;
		return `📍 ${label} ${location}`;
	});
}
