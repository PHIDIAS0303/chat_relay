import type {ControllerConfigFields} from "@clusterio/lib";
import type {EventValues} from "./chatMessages.js";
import {mapNotices, requiredText, type EventVariable} from "./notices.js";
import {formatCount} from "./outbound.js";

/** Read what the game server reported. A variable without a value is undefined. */
const VARIABLES = {
	filename: ({filename}: EventValues) => filename || undefined,
	action: ({action}: EventValues) => action || undefined,
	research: ({research}: EventValues) => research || undefined,
	rocket_noun: ({count}: EventValues) => {
		if (count === undefined) { return undefined; }
		return count === 1 ? "rocket" : "rockets";
	},
	death_action: ({player, cause}: EventValues) => {
		if (!player) { return undefined; }
		return cause ? `was killed by ${cause}` : "died";
	},
	// Status is determined only when the controller renders a state transition.
	status: ({status}: EventValues) => status,
	user: ({player}: EventValues) => player || undefined,
	online: ({online}: EventValues) => online,
	from_instance: ({fromInstance}: EventValues) => fromInstance,
	to_instance: ({toInstance}: EventValues) => toInstance,
	count: ({count}: EventValues) => (count === undefined ? undefined : formatCount.format(count)),
	cause: ({cause}: EventValues) => cause || undefined,
	technology: ({technology}: EventValues) => technology || undefined,
	achievement: ({achievement}: EventValues) => achievement || undefined,
} satisfies Record<EventVariable, (values: EventValues) => string | number | undefined>;

function entry<F extends keyof ControllerConfigFields>(
	label: string, field: F, placeholders: readonly EventVariable[] = [],
) {
	return {label, field, placeholders};
}

/** Built-in overrides in editor and warning order. Only notices have delivery settings. */
export const TEMPLATES = {
	CHAT: entry("Player chat", "chat_relay.player_chat_template", ["user"]),
	...mapNotices(item => entry(item.label, item.templateField, item.variables)),
	TRANSFER: entry("Player transfer", "chat_relay.template_player_transfers",
		["user", "from_instance", "to_instance", "online"]),
	RECONNECT: entry("Player reconnect", "chat_relay.template_player_reconnects", ["user", "online", "to_instance"]),
};

export type TemplateKind = keyof typeof TEMPLATES;
type Template = typeof TEMPLATES[TemplateKind];

/** Editable message bodies. Keep the shared layout outside the message editor. */
export const DEFAULT_BODIES: Record<TemplateKind, string> = {
	CHAT: "**`{user}`**: {content}",
	JOIN: "**`{user}`** {action} · {online} online",
	LEAVE: "**`{user}`** {action} · {online} online",
	KICK: "**`{user}`** {action} · {online} online",
	TRANSFER: "**`{user}`** moved from {from_instance} to {to_instance} · {online} online",
	RECONNECT: "**`{user}`** reconnected to {to_instance} · {online} online",
	DEATH: "**`{user}`** {death_action}. 💀",
	ACHIEVEMENT: "**`{user}`** unlocked an achievement! 🏆",
	ROCKET: "{count} {rocket_noun} launched",
	RESEARCH: "{research} has been researched",
	INSTANCE: "**INSTANCE {status}**",
	HOST: "**HOST {status}**",
	AUTOSAVE: "Autosave complete · {filename}",
};

export function namesSource(kind: "HOST" | "INSTANCE", layout?: string | null) {
	return layout?.includes("{instance_name}") || (kind === "HOST" && layout?.includes("{host_name}"));
}

export function editableBody(kind: TemplateKind, layout?: string | null) {
	if ((kind === "HOST" || kind === "INSTANCE") && !namesSource(kind, layout)) {
		return kind === "HOST" ? "**HOST {host_name} {status}**" : "**INSTANCE {instance_name} {status}**";
	}
	return DEFAULT_BODIES[kind];
}

export const TEMPLATE_KINDS = Object.keys(TEMPLATES) as readonly TemplateKind[];
export const EVENT_PLACEHOLDERS: ReadonlySet<string> = new Set(
	Object.values(TEMPLATES).flatMap(item => item.placeholders),
);

export function mapTemplates<T>(select: (template: Template) => T): Record<TemplateKind, T> {
	return Object.fromEntries(TEMPLATE_KINDS.map(kind => [kind, select(TEMPLATES[kind])])) as Record<TemplateKind, T>;
}

export function templateForField(field: string) {
	return Object.values(TEMPLATES).find(item => item.field === field);
}

export function templateKind(field: string) {
	return TEMPLATE_KINDS.find(kind => TEMPLATES[kind].field === field);
}

/** Chat must keep what was said. Another event may be described by its own variables alone. */
export function requiredVariables(kind?: TemplateKind): readonly EventVariable[] {
	return kind && kind !== "CHAT" ? TEMPLATES[kind].placeholders : [];
}

/** The settings of the combined messages. They have no notice, so no switch or route of their own. */
export function transferFields() {
	return Object.fromEntries((["TRANSFER", "RECONNECT"] as const).map(kind => {
		const {label, field, placeholders} = TEMPLATES[kind];
		return [field, {
			title: `${label} template`, type: "string" as const, optional: true, hidden: true,
			description: `Format for a ${label.toLowerCase()}. Include ${requiredText(placeholders)} ` +
				"or leave empty to use the shared template.",
		}];
	}));
}

/** The event's variables that have a value, each worked out once. */
export function eventVariables(kind: TemplateKind, values: EventValues = {}): Record<string, string> {
	return Object.fromEntries(TEMPLATES[kind].placeholders.flatMap(name => {
		const value = VARIABLES[name](values);
		return value === undefined ? [] : [[name, String(value)]];
	}));
}
