import type {BuiltinData} from "./builtin.js";
import type {ProviderData} from "./provider.js";
import {EventRegistry, type EventSpec, type RegisteredEvent} from "./registry.js";
import {definitions} from "./definitions.js";

export type Builtin = typeof definitions[number];
export type TemplateKind = Builtin["id"];
export type NoticeSpec = Extract<Builtin, {binding: {type: "notice"}}>;
export type NoticeKind = NoticeSpec["id"];
export type EventVariable = {[B in Builtin as B["id"]]: keyof B["variables"]}[TemplateKind];

export function createCatalog() {
	const registry = new EventRegistry();
	const entries = definitions.map(spec => [spec.id, registry.register<BuiltinData>(spec)]);
	const events = Object.fromEntries(entries) as Record<TemplateKind, RegisteredEvent<BuiltinData>>;
	const providers = new Map<string, RegisteredEvent<ProviderData>>();
	return {registry, events, providers};
}

export const catalog = createCatalog();
export type Catalog = ReturnType<typeof createCatalog>;
export const descriptor = (kind: TemplateKind) => catalog.events[kind].descriptor;

export function exampleFor(kind: TemplateKind, name?: string): EventSpec<BuiltinData>["example"] {
	const spec = definitions.find(item => item.id === kind)!;
	return name && "exampleAt" in spec ? spec.exampleAt(name) : spec.example;
}
