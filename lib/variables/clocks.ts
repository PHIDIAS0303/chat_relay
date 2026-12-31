import {discordTimestamp, type TimestampStyle} from "../markup.js";
import type {Fields} from "./types.js";

/** How `{datetime}` is written without a style of its own: the time of day, `14:32`. */
export const DEFAULT_TIMESTAMP_STYLE: TimestampStyle = "t";

export type Clock = "datetime" | "utctime" | "utc";

export const DATE_FORMATS: Record<Exclude<TimestampStyle, "R">, Intl.DateTimeFormatOptions> = {
	t: {timeStyle: "short"},
	T: {timeStyle: "medium"},
	d: {dateStyle: "short"},
	D: {dateStyle: "long"},
	f: {dateStyle: "long", timeStyle: "short"},
	F: {dateStyle: "full", timeStyle: "short"},
	s: {dateStyle: "short", timeStyle: "short"},
	S: {dateStyle: "short", timeStyle: "medium"},
};

/** Relative time is independent of the zone and stays live in Discord. */
export function clockText(seconds: number, clock: Clock, style: TimestampStyle): string {
	if (clock === "datetime" || style === "R") { return discordTimestamp(seconds, style); }
	const format = new Intl.DateTimeFormat("en-GB", {
		...DATE_FORMATS[style], timeZone: "UTC", hourCycle: "h23",
	});
	return format.format(seconds * 1000);
}

export const clocks = {
	datetime: {
		kind: "timestamp", clock: "discord", description: "Discord time", example: "Discord time",
		missing: "literal", read: input => input.seconds,
	},
	utctime: {
		kind: "timestamp", clock: "utc", description: "UTC time", example: "UTC time",
		aliases: ["utc", "servertime"], missing: "literal", read: input => input.seconds,
	},
} satisfies Fields<unknown>;
