import {Type} from "@sinclair/typebox";
import {CHAT_PREFIX} from "./outbound.js";
import type {ChatKind} from "./chatMessages.js";

/** Only report whether the operator configured a share for a saved chat route. */
export class AtlasShareRequest {
	declare ["constructor"]: typeof AtlasShareRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = "core.controller.get_config" as const;
	static Response = {jsonSchema: Type.Boolean(), fromJSON: (configured: boolean) => configured};
}

export const PING_MODES = ["off", "as-typed", "coordinates", "map-preview"] as const;
export type PingMode = typeof PING_MODES[number];
export const PING_LABELS: Record<PingMode, string> = {
	off: "Off", "as-typed": "As typed", coordinates: "Coordinates", "map-preview": "Coordinates",
};
// Older installations can keep the saved map-preview value until the next edit.
export const showsCoordinates = (mode: PingMode) => mode === "coordinates" || mode === "map-preview";
export const DEFAULT_PING_MODE = "coordinates";

/** Development builds stored true for Coordinates and false for As typed. See docs/compatibility.md. */
export function parsePingMode(value: unknown): PingMode | undefined {
	if (typeof value === "boolean") { return value ? "coordinates" : "as-typed"; }
	return PING_MODES.find(mode => mode === value);
}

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

export interface MapPoint {x: number; y: number; surface: string | null}

function locationOf(body: string | undefined) {
	if (!body) { return null; }
	const parts = body.split(",").map(part => part.trim());
	if (parts.length < 2 || parts.length > 3 || parts[2] === "") { return null; }
	const x = coordinate(parts[0]);
	const y = coordinate(parts[1]);
	if (x === null || y === null) { return null; }
	const surface = parts[2] ?? "";
	const label = planets.has(surface) ? surface[0].toUpperCase() + surface.slice(1) : surface;
	const location = `(${x}, ${y})`;
	const point: MapPoint = {x: Number(x), y: Number(y), surface: surface.replace(/\\(.)/g, "$1") || null};
	return {point, text: label ? `${label} ${location}` : location};
}

/** Join only at a removed pin. Leave spacing elsewhere in the player's message alone. */
function joinText(left: string, right: string) {
	const before = left.trimEnd();
	const after = right.trimStart();
	if (!before || !after || /^[.,!?;:)]/.test(after) || before.endsWith("(")) { return before + after; }
	return `${before} ${after}`;
}

/** Suppressed lines have null content. Readable coordinates expose the first point for an authorized Atlas share. */
export function formatPings(
	{kind, message}: {kind: ChatKind; message: string}, mode: PingMode,
	locationIcon?: (surface: string) => string,
): {content: string | null; point?: MapPoint} {
	let point: MapPoint | undefined;
	if (mode === "as-typed" || kind !== "CHAT" || !message.includes("\\[gps=")) { return {content: message}; }
	// The player name is a code span. Only change what follows it.
	const author = CHAT_PREFIX.exec(message)?.[0] ?? "";
	const text = message.slice(author.length);
	const parts: string[] = [];
	let end = 0;
	for (const match of text.matchAll(GPS)) {
		const location = locationOf(match[1]);
		if (!location) { continue; }
		parts.push(text.slice(end, match.index));
		if (mode !== "off") {
			point ??= location.point;
			if (end > 0 && end === match.index) { parts.push(" "); }
			const {surface} = location.point;
			const icon = surface && locationIcon?.(surface);
			parts.push(`${icon || "📍"} ${location.text}`);
		}
		end = match.index + match[0].length;
	}
	if (!end) { return {content: message}; }
	parts.push(text.slice(end));
	const result = mode === "off" ? parts.reduce(joinText) : parts.join("");
	return {content: result ? author + result : null, point};
}

export function discordContent(line: {kind: ChatKind; message: string}, mode: PingMode) {
	return formatPings(line, mode).content;
}
