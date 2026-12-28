import {Type, type Static} from "@sinclair/typebox";
import type {IUser} from "@clusterio/lib";
import {oneLine} from "./oneLine.js";

export const ICON_CAPACITY = 2000;
export const serverIdSchema = Type.String({pattern: "^[0-9]{17,19}$"});
export const EMOJI_NAME = /^[A-Za-z0-9_]{2,32}$/;
export const emojiNameSchema = Type.String({pattern: EMOJI_NAME.source});
export const GRAPHICS_REVISION = /^graphics:[a-f0-9]{64}$/;
export function prototypeSlug(id: string) {
	return id.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

export const ICON_TYPES = ["item", "space-location", "entity", "virtual-signal", "fluid"] as const;
export const SelectableCategory = Type.Union(ICON_TYPES.map(type => Type.Literal(type)));
export const IconCategory = Type.Union([SelectableCategory, Type.Literal("quality")]);
export type IconCategory = Static<typeof IconCategory>;
export const ICON_STATES = ["new", "changed", "unchanged", "missing", "unused", "unavailable", "unknown"] as const;
export type IconState = typeof ICON_STATES[number];
const count = Type.Integer({minimum: 0});
const nullableCount = Type.Union([count, Type.Null()]);
const nullableText = Type.Union([Type.String(), Type.Null()]);

/** Numbers retain the instance-based CLI protocol. A pack target never resolves through an instance. */
export type IconTarget = number | {packId: number};

export const IconReportSchema = Type.Object({
	server: Type.Optional(Type.Object({
		id: serverIdSchema, name: Type.String(), capacity: count, canCreate: Type.Boolean(),
	}, {additionalProperties: false})),
	instanceId: Type.Optional(Type.Integer()),
	packId: Type.Union([Type.Integer(), Type.Null()]),
	packName: nullableText,
	checkedAt: count,
	applicationId: nullableText,
	used: nullableCount,
	remaining: nullableCount,
	pending: nullableCount,
	usable: nullableCount,
	unique: nullableCount,
	creates: nullableCount,
	counts: Type.Union([Type.Object({
		new: count, changed: count, unchanged: count, missing: count, unused: count, unavailable: count,
	}), Type.Null()]),
	steps: Type.Array(Type.String()),
	exitCode: Type.Union([Type.Literal(0), Type.Literal(1), Type.Literal(2)]),
	revision: nullableText,
	layout: Type.Optional(Type.Object({
		packId: Type.Integer(), revision: Type.String({pattern: GRAPHICS_REVISION.source}),
		groups: Type.Array(Type.Object({
			id: Type.String(), label: Type.String(), png: Type.String(), rows: Type.Array(Type.Array(Type.String())),
		})),
	})),
	qualities: Type.Array(Type.Object({
		id: Type.String(), label: Type.String(),
	})),
	rows: Type.Array(Type.Object({
		quality: Type.Optional(Type.String()),
		category: IconCategory,
		id: Type.String(), label: Type.String(),
		state: Type.Union(ICON_STATES.map(state => Type.Literal(state))),
		conflict: Type.Boolean(),
		imageGroup: Type.Optional(count),
		reusable: Type.Optional(Type.Boolean()),
		emojiId: Type.Optional(Type.String({pattern: "^[0-9]{17,19}$"})),
		emojiName: Type.Optional(emojiNameSchema),
		removal: Type.Optional(Type.Object({
			entries: Type.Integer({minimum: 1}), packs: Type.Integer({minimum: 1}),
			fingerprint: Type.String({pattern: "^[a-f0-9]{64}$"}),
		}, {additionalProperties: false})),
	})),
});
export type IconReport = Static<typeof IconReportSchema>;
export type EmojiLayout = NonNullable<IconReport["layout"]>;
export type ReportRow = IconReport["rows"][number];

export class IconDoctorRequest {
	declare ["constructor"]: typeof IconDoctorRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;

	static permission(user: IUser) {
		user.checkPermission("core.controller.get_config");
		user.checkPermission("core.instance.get_config");
		user.checkPermission("chat_relay.channel.check");
	}

	static Response = {jsonSchema: IconReportSchema, fromJSON: (result: IconReport) => result};
	static jsonSchema = Type.Object({instanceId: Type.Integer()}, {additionalProperties: false});

	constructor(public instanceId: number) {}

	static fromJSON(json: Static<typeof IconDoctorRequest.jsonSchema>) {
		return new this(json.instanceId);
	}
}

export function iconSource({revision}: IconReport) {
	return revision && GRAPHICS_REVISION.test(revision) ? "Asset Library" : "No catalog";
}

export function formatDoctor(report: IconReport) {
	const {counts, applicationId, packId, packName, checkedAt, unique, usable, pending, remaining} = report;
	const status = ["Healthy", "Needs attention", "Incomplete"][report.exitCode];
	const scope = report.instanceId === undefined ? "" : `Instance ${report.instanceId} • `;
	const lines = [
		`Icon registry • ${status} • ${new Date(checkedAt).toISOString()}`,
		`${scope}${oneLine(packName ?? "Unknown pack")} (${packId ?? "unknown"})`,
		`${iconSource(report)} • Usable ${usable ?? "unknown"} • Unique ${unique ?? "unknown"}`,
		`Application ${applicationId ?? "unknown"} • Free slots ${remaining ?? "unknown"} of ${ICON_CAPACITY}`,
		`Pending creates ${pending ?? "unknown"} • Uploads for full coverage ${report.creates ?? "unknown"}`,
		counts ? `Verified ${counts.unchanged} • New ${counts.new} • Changed ${counts.changed}` +
			` • Missing ${counts.missing} • Unused ${counts.unused} • Unavailable ${counts.unavailable}`
			: "Coverage unknown",
		...report.steps,
	];
	return lines.join("\n");
}
