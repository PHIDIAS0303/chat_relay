import type {EventValues} from "./chatMessages.js";
import {requiredText, type EventVariable} from "./notices.js";
import {catalog, descriptor, type TemplateKind, type Builtin, type NoticeSpec} from "./events/catalog.js";
import {prepareBody} from "./events/builtin.js";
import {exampleText} from "./events/registry.js";
import {visible} from "./variables/context.js";

export type {TemplateKind} from "./events/catalog.js";

type TemplateField = `chat_relay.template_${NoticeSpec["binding"]["suffix"]}`
	| Exclude<Builtin["binding"], {type: "notice"}>["field"];
type Template = {
	label: string;
	field: TemplateField;
	placeholders: readonly EventVariable[];
};

export const TEMPLATE_KINDS = catalog.registry.list().map(event => event.id as TemplateKind);
export const TEMPLATES = Object.fromEntries(TEMPLATE_KINDS.map((kind): [TemplateKind, Template] => {
	const {label, binding, fields} = descriptor(kind);
	if (binding.type === "provider") { throw new Error("Expected a built-in"); }
	const field = binding.type === "notice" ? `chat_relay.template_${binding.suffix}` : binding.field;
	return [kind, {label, field: field as TemplateField, placeholders: Object.keys(fields) as EventVariable[]}];
})) as Record<TemplateKind, Template>;

export const DEFAULT_BODIES = Object.fromEntries(TEMPLATE_KINDS.map(kind => (
	[kind, descriptor(kind).template]
))) as Record<TemplateKind, string>;

export function editableBody(kind: TemplateKind, layout?: string | null) {
	const {template, sourceNaming} = descriptor(kind);
	return prepareBody(template, sourceNaming, layout);
}

export function pickerFields(kind: TemplateKind) {
	const {fields} = descriptor(kind);
	return TEMPLATES[kind].placeholders.filter(name => visible(fields[name]));
}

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
	return kind && descriptor(kind).requirement.rule === "content-or-event-field" ? TEMPLATES[kind].placeholders : [];
}

/** The settings of the combined messages. They have no notice, so no switch or route of their own. */
export function transferFields() {
	const paired = TEMPLATE_KINDS.filter(id => descriptor(id).binding.type === "paired");
	return Object.fromEntries(paired.map(kind => {
		const {label, field, placeholders} = TEMPLATES[kind];
		return [field, {
			title: `${label} template`, type: "string" as const, optional: true, hidden: true,
			description: `Format for a ${label.toLowerCase()}. Include ${requiredText(placeholders)} ` +
				"or leave empty to use the shared template.",
		}];
	}));
}

export function eventVariables(kind: TemplateKind, data: EventValues = {}): Record<string, string> {
	const event = catalog.events[kind];
	const resolver = event.begin({mode: "preview", seconds: 0, source: event.spec.example.source, data})
		.bind({scope: "default"});
	return Object.fromEntries(TEMPLATES[kind].placeholders.flatMap(name => {
		const field = resolver.resolve(name)!;
		return field.value === undefined ? [] : [[name, exampleText(field)]];
	}));
}
