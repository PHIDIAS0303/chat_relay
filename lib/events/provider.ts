import {isBaseVariable} from "../baseVariables.js";
import {withoutLinks} from "../markup.js";
import type {PluginTemplateNotice} from "../notices.js";
import {pluginSchema, pluginValues} from "../pluginTemplates.js";
import {variablesFor} from "../variables/context.js";
import {formatFrame, formatters, sentence} from "../variables/format.js";
import type {Fields, PluginLabel, RenderContext, TemplateVariable} from "../variables/types.js";
import type {Binding, Descriptor, EventSpec} from "./registry.js";

export type ProviderData = Readonly<Record<string, PluginLabel>>;
type ProviderBinding = Extract<Binding, {type: "provider"}>;
export type ProviderSpec = EventSpec<ProviderData> & {binding: ProviderBinding};

export function providerFields(values: ProviderData): Fields<ProviderData> {
	return Object.fromEntries(Object.keys(values).map(key => {
		const name = key.slice("plugin.".length);
		const field: TemplateVariable<ProviderData, "pluginLabel"> = {
			kind: "pluginLabel", description: name, missing: "blank",
			...!isBaseVariable(name) && {aliases: [name]},
			read: ({data}) => data[key],
		};
		return [key, field];
	}));
}

const source = {
	kind: "instance", id: 0, instanceName: "Nauvis Hub", hostName: "Example host",
	version: "2.0.77", port: 34200, whitelist: true, modPack: "Vanilla Plus",
} as const;

// A dashboard sample is a complete message. Apply the same final link check as delivery,
// including links assembled across variable boundaries, before limiting its wire length.
function providerSample(template: string, ctx: RenderContext<ProviderData>) {
	const result = formatFrame(template, ctx.bind({scope: "default"}), formatters())!;
	return sentence(withoutLinks(result.text));
}

export function providerSpec(
	row: Omit<PluginTemplateNotice, "sample" | "template">, template: string,
	api: "chatRelay" | "chatRelayV1" = "chatRelay",
): ProviderSpec {
	const {key, owner, label, description, fields, initial} = row;
	const data = pluginValues(fields);
	const target = initial?.maintenance ? "maintenance" : "chat";
	return {
		id: key, label, description, group: owner, template,
		binding: {
			type: "provider", owner, schema: pluginSchema(fields), enabled: initial?.enabled ?? false,
			target: initial?.both ? "both" : target,
		},
		example: {source, data}, variables: providerFields(data), requirement: {rule: "fixed-text-allowed"},
		...api === "chatRelay" && {original: ctx => providerSample(template, ctx)},
		capabilities: {test: "preview"},
	};
}

export function providerInitial({enabled, target}: ProviderBinding) {
	if (!enabled && target === "chat") { return undefined; }
	return {enabled, maintenance: target !== "chat", ...target === "both" && {both: true}};
}

/** The released wire format distinguishes v1 integers from numeric-looking labels. */
export function providerRow(event: Descriptor): PluginTemplateNotice {
	const {id: key, label, description, binding, template} = event;
	if (binding.type !== "provider") { throw new Error("Missing provider binding"); }
	const numeric = new Set(binding.schema.split(",").filter(s => s.endsWith(":number")).map(s => s.split(":")[0]));
	const fields = Object.fromEntries(Object.entries(event.fields).map(([canonical, {example}]) => {
		const name = canonical.slice("plugin.".length);
		return [name, numeric.has(name) ? Number(example) : example];
	}));
	let {sample} = event;
	// A dashboard request can arrive days after registration. Only the clock is live.
	if (/\{(?:datetime|utctime|utc)[:}]/.test(template)) {
		const data = pluginValues(fields);
		const ctx = variablesFor(providerFields(data))({
			data, source, seconds: Math.floor(Date.now() / 1000), mode: "preview",
		});
		sample = providerSample(template, ctx).text;
	}
	const initial = providerInitial(binding);
	return {
		owner: binding.owner, key, label, description, fields,
		sample: sample.slice(0, 512).replace(/[\uD800-\uDBFF]$/, ""), ...initial && {initial},
	};
}
