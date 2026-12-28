import type * as lib from "@clusterio/lib";
import {Type, type Static} from "@sinclair/typebox";
import type {ChatKind} from "./chatMessages.js";
import {CHECK_CHANNEL_PERMISSION} from "./permissions.js";
import {Choice, MAX_PLUGIN_NOTICES} from "./pluginSettings.js";

export const MAX_TEMPLATE_LENGTH = 200;

// Only display data crosses the control link. No provider code or event emission endpoint.
const PluginNoticeSchema = Type.Object({
	owner: Type.String({maxLength: 64}), key: Type.String({maxLength: 129}),
	label: Type.String({maxLength: 64}), description: Type.String({maxLength: 200}),
	sample: Type.String({maxLength: 512}),
}, {additionalProperties: false});
export type PluginNotice = Static<typeof PluginNoticeSchema>;

export class PluginNoticesRequest {
	declare ["constructor"]: typeof PluginNoticesRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = "core.controller.get_config" as const;
	static Response = {
		jsonSchema: Type.Array(PluginNoticeSchema, {maxItems: MAX_PLUGIN_NOTICES}),
		fromJSON: (result: PluginNotice[]) => result,
	};
}

// Keep the original closed response schema intact for dashboards that only display routing controls.
const PluginTemplateNoticeSchema = Type.Object({
	...PluginNoticeSchema.properties,
	fields: Type.Record(Type.String(), Type.Union([Type.String({maxLength: 100}), Type.Integer()]), {
		maxProperties: 8,
	}),
	/** The author's default. Absent when the event starts off. */
	initial: Type.Optional(Choice),
}, {additionalProperties: false});
export type PluginTemplateNotice = Static<typeof PluginTemplateNoticeSchema> & {template?: string};

/** A variable that a plugin offers to every template. */
const SharedVariableSchema = Type.Object({
	name: Type.String({maxLength: 129}), example: Type.String({maxLength: 64}),
}, {additionalProperties: false});
export type SharedVariable = Static<typeof SharedVariableSchema>;

export class PluginTemplatesRequest {
	declare ["constructor"]: typeof PluginTemplatesRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = "core.controller.get_config" as const;
	static Response = {
		jsonSchema: Type.Object({
			events: Type.Array(PluginTemplateNoticeSchema, {maxItems: MAX_PLUGIN_NOTICES}),
			variables: Type.Array(SharedVariableSchema, {maxItems: MAX_PLUGIN_NOTICES}),
		}, {additionalProperties: false}),
		fromJSON: (result: {events: PluginTemplateNotice[], variables: SharedVariable[]}) => result,
	};
}

/** The old request has a closed response. Only newer editors request the source text. */
export class PluginTemplateSourcesRequest {
	declare ["constructor"]: typeof PluginTemplateSourcesRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission = "core.controller.get_config" as const;
	static Response = {
		jsonSchema: Type.Object({
			events: Type.Array(Type.Object({
				...PluginTemplateNoticeSchema.properties,
				template: Type.Optional(Type.String({maxLength: MAX_TEMPLATE_LENGTH})),
			}, {additionalProperties: false}), {maxItems: MAX_PLUGIN_NOTICES}),
			variables: Type.Array(SharedVariableSchema, {maxItems: MAX_PLUGIN_NOTICES}),
		}, {additionalProperties: false}),
		fromJSON: (result: {events: PluginTemplateNotice[], variables: SharedVariable[]}) => result,
	};
}

export type NoticeKind = Exclude<ChatKind, "CHAT"> | "INSTANCE" | "HOST";
export type TestKind = NoticeKind;

/** What an event's own template can use beside `{content}`. `lib/templates.ts` reads each from the event. */
export type EventVariable = "user" | "online" | "from_instance" | "to_instance" | "count" | "cause" | "technology"
	| "achievement" | "filename" | "status" | "action" | "rocket_noun" | "research" | "death_action";

/** `{content}, {user} or {online}`: the placeholders of which a template needs at least one. */
export function requiredText(variables: readonly EventVariable[] = []) {
	const fields = ["content", ...variables].map(name => `{${name}}`);
	return fields.length > 1 ? `${fields.slice(0, -1).join(", ")} or ${fields.at(-1)}` : fields[0];
}

interface NoticeOptions {
	enabled?: boolean;
	maintenance?: boolean;
	variables?: readonly EventVariable[];
}

function notice<S extends string>(
	suffix: S, label: string, description: string,
	{enabled = true, maintenance = false, variables = []}: NoticeOptions = {},
) {
	return {
		label, description, enabled, maintenance, variables,
		field: `chat_relay.notify_${suffix}` as const,
		bothField: `chat_relay.both_${suffix}` as const,
		maintenanceField: `chat_relay.maintenance_${suffix}` as const,
		templateField: `chat_relay.template_${suffix}` as const,
	};
}

/** The same events, in dashboard order, drive registration, settings, routing and tests. */
export const NOTICES = {
	INSTANCE: notice("instance_status", "Instance status", "Post starts, stops and failed starts.",
		{maintenance: true, variables: ["status"]}),
	JOIN: notice("player_joins", "Player joins", "Post who joined and the online count.",
		{variables: ["user", "online", "action"]}),
	HOST: notice("host_connections", "Host connections",
		"Post connections and disconnections using the Default row.", {maintenance: true, variables: ["status"]}),
	LEAVE: notice("player_leaves", "Player leaves", "Post who left and the online count.",
		{variables: ["user", "online", "action"]}),
	AUTOSAVE: notice("autosaves", "Autosaves", "Post the filename when an autosave finishes.",
		{enabled: false, maintenance: true, variables: ["filename"]}),
	KICK: notice("player_kicks", "Player kicks", "Post who was kicked and the reason given.",
		{variables: ["user", "online", "action"]}),
	DEATH: notice("player_deaths", "Player deaths", "Show who died and the cause when known. Requires save patching.",
		{variables: ["user", "cause", "death_action"]}),
	ACHIEVEMENT: notice("achievements", "Achievements",
		"Show achievement unlocks reported by Factorio. Requires save patching and an eligible save.",
		{variables: ["user", "achievement"]}),
	ROCKET: notice("rocket_launched", "Rocket launched",
		"Announce each milestone once per force at 1, 2, 5, 10, 20, 50, 100, 200, 500, 1,000, 2,000, 5,000 launches " +
		"and so on. The 1, 2, 5 pattern repeats at each power of ten. Requires save patching.",
		{variables: ["count", "rocket_noun"]}),
	RESEARCH: notice("research_finished", "Research Complete",
		"Announce completed research with its technology icon when available. Requires save patching.",
		{variables: ["technology", "research"]}),
} as const satisfies Record<NoticeKind, ReturnType<typeof notice>>;

type Notice = typeof NOTICES[NoticeKind];
export const NOTICE_KINDS = Object.keys(NOTICES) as readonly NoticeKind[];

export function mapNotices<T>(select: (notice: Notice) => T): Record<NoticeKind, T> {
	return Object.fromEntries(NOTICE_KINDS.map(kind => [kind, select(NOTICES[kind])])) as Record<NoticeKind, T>;
}

export const MAINTENANCE_FIELDS = mapNotices(item => item.maintenanceField);

export type NoticeFields = Record<Notice["field" | "maintenanceField" | "bothField"], boolean>
	& Record<Notice["templateField"], string | null>;

export function noticeFields() {
	const flag = (title: string, description: string, initialValue: boolean) => ({
		title, description, type: "boolean" as const, initialValue, hidden: true,
	});
	return Object.fromEntries(NOTICE_KINDS.flatMap(kind => {
		const item = NOTICES[kind];
		const name = item.label.toLowerCase();
		return [
			[item.templateField, {
				title: `Template for ${name}`, type: "string", optional: true, hidden: true,
				description: `Format for ${name}. Include ${requiredText(item.variables)} ` +
					"or leave empty to use the shared template.",
			}],
			[item.field, flag(`Notify ${item.label}`, item.description, item.enabled)],
			[item.bothField, flag(`Both channels for ${name}`,
				`Also send ${name} to the regular channel when routed to maintenance.`, false)],
			[item.maintenanceField, flag(`Maintenance channel for ${name}`,
				`Route ${name} to the maintenance channel when separate routing is enabled.`, item.maintenance)],
		] as const;
	}));
}

/** Only controller editors with channel access can send a sample to the saved route. */
export class TestNotificationRequest {
	declare ["constructor"]: typeof TestNotificationRequest;
	static type = "request" as const;
	static src = "control" as const;
	static dst = "controller" as const;
	static plugin = "chat_relay" as const;
	static permission(user: lib.IUser) {
		user.checkPermission("core.controller.update_config");
		user.checkPermission(CHECK_CHANNEL_PERMISSION);
	}

	constructor(
		public kind: TestKind,
		public instanceId: number | null,
		public chat: string | null,
		public maintenance: string | null,
		public server: string,
		public template: string,
		public both?: boolean,
		/** `template` is the event's own. It may use the variables of the event. */
		public custom?: boolean,
		public layout?: string,
	) {}

	static jsonSchema = Type.Object({
		kind: Type.Union(NOTICE_KINDS.map(kind => Type.Literal(kind))),
		instanceId: Type.Union([Type.Integer(), Type.Null()]),
		chat: Type.Union([Type.String({maxLength: 19}), Type.Null()]),
		both: Type.Optional(Type.Boolean()),
		custom: Type.Optional(Type.Boolean()),
		layout: Type.Optional(Type.String({maxLength: MAX_TEMPLATE_LENGTH})),
		maintenance: Type.Union([Type.String({maxLength: 19}), Type.Null()]),
		server: Type.String({maxLength: 19}),
		template: Type.String({maxLength: MAX_TEMPLATE_LENGTH}),
	});

	static fromJSON(json: Static<typeof TestNotificationRequest.jsonSchema>) {
		return new this(
			json.kind, json.instanceId, json.chat, json.maintenance, json.server, json.template,
			json.both, json.custom, json.layout,
		);
	}
}

// Give the new dashboard a distinct request. A pre-upgrade controller must never silently
// discard the wrapper or send a sample without the new event fields.
export class LayeredTestRequest extends TestNotificationRequest {}
