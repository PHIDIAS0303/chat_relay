import type {BuiltinData} from "./builtin.js";
import type {ProviderData} from "./provider.js";
import {EventRegistry, type RegisteredEvent} from "./registry.js";
import {chat} from "./chat.js";
import {instance} from "./instance.js";
import {join} from "./join.js";
import {host} from "./host.js";
import {leave} from "./leave.js";
import {autosave} from "./autosave.js";
import {kick} from "./kick.js";
import {death} from "./death.js";
import {achievement} from "./achievement.js";
import {rocket} from "./rocket.js";
import {research} from "./research.js";
import {transfer} from "./transfer.js";
import {reconnect} from "./reconnect.js";

// Registration order is also settings, editor and validation order.
export const definitions = [
	chat, instance, join, host, leave, autosave, kick, death,
	achievement, rocket, research, transfer, reconnect,
] as const;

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

export function exampleFor(kind: TemplateKind, name?: string) {
	const spec = definitions.find(item => item.id === kind)!;
	return name && "exampleAt" in spec ? spec.exampleAt(name) : spec.example;
}
