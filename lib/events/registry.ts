import type {Target} from "../sides.js";
import {TIMESTAMP_STYLES} from "../markup.js";
import {snapshot, variablesFor} from "../variables/context.js";
import {formatFrame, formatters, type Fragment} from "../variables/format.js";
import type {
	FieldInfo, Fields, RenderContext, RenderInput, Snapshot, Source, TemplateVariable, Resolved,
} from "../variables/types.js";

export type Binding =
	| {readonly type: "notice", readonly suffix: string, readonly enabled: boolean, readonly target: Target}
	| {
		readonly type: "chat", readonly field: "chat_relay.player_chat_template",
		readonly direction: "chat_relay.factorio_to_discord",
	}
	| {readonly type: "paired", readonly field: `chat_relay.template_${string}`}
	| {
		readonly type: "provider", readonly owner: string, readonly schema: string,
		readonly enabled: boolean, readonly target: Target,
	};

export type Requirement =
	| {readonly rule: "content-or-event-field"}
	| {readonly rule: "one-of", readonly names: readonly [string, ...string[]]}
	| {readonly rule: "fixed-text-allowed"};

export interface EventCapabilities {
	readonly test: "preview" | "send";
	readonly help?: string;
	readonly presentation?: {readonly media: "map" | "research" | "achievement", readonly field?: string};
}

export interface SourceNaming {
	readonly tokens: readonly string[];
	readonly label: string;
	readonly namedLabel: string;
}

export interface EventSpec<D, Id extends string = string> {
	readonly id: Id;
	readonly label: string;
	readonly description: string;
	readonly group: string;
	readonly icon?: string;
	readonly binding: Binding;
	readonly variables: Fields<D>;
	readonly template: string;
	readonly sourceNaming?: SourceNaming;
	readonly requirement: Requirement;
	readonly example: {readonly source: Source, readonly data: Snapshot<D>};
	/** Additional cases to preview when an override uses an optional variable. */
	readonly previews?: readonly {
		readonly field: string;
		readonly label: string;
		readonly example: EventSpec<D>["example"];
	}[];
	readonly original?: (input: RenderContext<D>) => Fragment;
	readonly capabilities: EventCapabilities;
}

export type Descriptor = Omit<EventSpec<never>, "example" | "previews" | "variables" | "original"> & {
	readonly sourceKind: Source["kind"];
	readonly sample: string;
	readonly fields: Readonly<Record<string, FieldInfo & {readonly example: string}>>;
};

export interface RegisteredEvent<D> {
	readonly spec: EventSpec<D>;
	readonly descriptor: Descriptor;
	readonly begin: (input: RenderInput<D>, shared?: (name: string) => string | undefined,
		examples?: Readonly<Record<string, string>>) => RenderContext<D>;
	readonly dispose: () => void;
}

export function exampleText(field: Resolved) {
	if (field.value === null || field.value === undefined) { return ""; }
	if (field.kind === "fragment") { return field.value.code; }
	if (field.kind === "pluginLabel") { return field.value.label; }
	if (field.kind === "number") { return formatters().number(field.value, field, {bold: false, inCode: false}).text; }
	return String(field.value);
}

export function requiredNames(requirement: Requirement, fields: readonly string[]) {
	if (requirement.rule === "fixed-text-allowed") { return []; }
	return requirement.rule === "one-of" ? requirement.names : ["content", ...fields];
}

export function accepts(text: string, requirement: Requirement, fields: readonly string[]) {
	const names = requiredNames(requirement, fields);
	return !names.length || names.some(name => text.includes(`{${name}}`));
}

type ProviderField = TemplateVariable<unknown, "pluginLabel">;

/** One registry per controller or offline catalog. No plugin state crosses that boundary. */
export class EventRegistry {
	private readonly events = new Map<string, Descriptor>();
	private readonly keys = new Set<string>();
	private readonly providers = new Map<string, ProviderField>();
	private revision = 0;

	describe(id: string) { return this.events.get(id); }
	list(): readonly Descriptor[] { return [...this.events.values()]; }

	registerServerVariables(owner: string, fields: Readonly<Record<string, ProviderField>>) {
		const entries = Object.entries(fields).map(([name, field]) => [`${owner}.${name}`, field] as const);
		variablesFor({}, Object.fromEntries(entries));
		if (entries.some(([key]) => this.providers.has(key))) { throw new Error("Duplicate server variable"); }
		for (const [key, field] of entries) { this.providers.set(key, field); }
		this.revision += 1;
		let active = true;
		return () => {
			if (!active) { return; }
			active = false;
			for (const [key] of entries) { this.providers.delete(key); }
			this.revision += 1;
		};
	}

	register<D>(spec: EventSpec<D>): RegisteredEvent<D> {
		const {id, label, description, group, icon, binding, template, requirement, capabilities, sourceNaming} = spec;
		let key = id;
		if (binding.type === "notice") { key = `chat_relay.template_${binding.suffix}`; }
		if ("field" in binding) { key = binding.field; }
		if (!id || this.events.has(id) || this.keys.has(key)) { throw new Error(`Duplicate event or key: ${id}`); }
		const names = Object.keys(spec.variables);
		if (!template.trim() || !accepts(template, requirement, names)) { throw new Error(`Invalid default: ${id}`); }
		let active = true;
		let revision = -1;
		let compiled: ReturnType<typeof variablesFor<D>>;
		const begin: RegisteredEvent<D>["begin"] = (input, shared, examples) => {
			if (!active) { throw new Error(`Disposed event: ${id}`); }
			if (revision !== this.revision) {
				compiled = variablesFor(spec.variables, Object.fromEntries(this.providers));
				revision = this.revision;
			}
			return compiled(input, shared, examples);
		};
		const preview = begin({...spec.example, mode: "preview", seconds: 0});
		const resolver = preview.bind({scope: "default"});
		for (const [, name, style] of template.matchAll(/\{([\w.]+)(?::(\w+))?\}/g)) {
			if (name === "content" && !style) { continue; }
			const field = resolver.describe(name);
			if (!field || (style && (field.kind !== "timestamp" || !TIMESTAMP_STYLES.some(s => s === style)))) {
				throw new Error(`Unknown default field: ${name}`);
			}
		}
		for (const name of requiredNames(requirement, names)) {
			if (name !== "content" && !resolver.describe(name)) { throw new Error(`Unknown requirement: ${name}`); }
		}
		const fields = Object.fromEntries(names.map(name => {
			const field = resolver.resolve(name)!;
			if (field.value === undefined && field.missing === "original" && field.example === undefined) {
				throw new Error(`Missing example: ${id}.${name}`);
			}
			return [name, {...resolver.describe(name)!, example: field.example ?? exampleText(field)}];
		}));
		const sample = spec.original?.(preview) ?? formatFrame(template, resolver, formatters());
		if (!sample) { throw new Error(`Invalid example: ${id}`); }
		const descriptor = snapshot({
			id, label, description, group, binding, template, requirement, capabilities, fields, sample: sample.text,
			sourceKind: preview.source.kind,
			...icon && {icon}, ...sourceNaming && {sourceNaming},
		});
		this.events.set(id, descriptor);
		this.keys.add(key);
		return {spec, descriptor, begin, dispose: () => {
			if (!active) { return; }
			active = false;
			this.events.delete(id);
			this.keys.delete(key);
		}};
	}
}
