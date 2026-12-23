import type {ControllerConfigFields} from "@clusterio/lib";
import {mapNotices} from "./notices.js";

function entry<F extends keyof ControllerConfigFields>(label: string, field: F, placeholders: readonly string[] = []) {
	return {label, field, placeholders};
}

/** Built-in overrides in editor and warning order. Only notices have delivery settings. */
export const TEMPLATES = {
	CHAT: entry("Player chat", "chat_relay.player_chat_template", ["user"]),
	...mapNotices(item => entry(item.label, item.templateField)),
};

export type TemplateKind = keyof typeof TEMPLATES;
type Template = typeof TEMPLATES[TemplateKind];
export const TEMPLATE_KINDS = Object.keys(TEMPLATES) as readonly TemplateKind[];
export const EVENT_PLACEHOLDERS = new Set(Object.values(TEMPLATES).flatMap(item => item.placeholders));

export function mapTemplates<T>(select: (template: Template) => T): Record<TemplateKind, T> {
	return Object.fromEntries(TEMPLATE_KINDS.map(kind => [kind, select(TEMPLATES[kind])])) as Record<TemplateKind, T>;
}

export function templateForField(field: string) {
	return Object.values(TEMPLATES).find(item => item.field === field);
}
