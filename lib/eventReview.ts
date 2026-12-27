import {hash} from "node:crypto";
import {DEFAULT_TEMPLATE} from "../index.js";
import type {PluginTemplateNotice, SharedVariable} from "./notices.js";
import {choices, describeDelivery, initialChoices, PLUGIN_NOTIFICATIONS} from "./pluginSettings.js";
import {fitsEvent, PLUGIN_TEMPLATES, pluginSchema, pluginTemplates, variableName} from "./pluginTemplates.js";
import {keyOf, SEPARATE_MAINTENANCE, TEMPLATE, valuesOf} from "./settings.js";
import {decodeOverride} from "./templateMode.js";

type Sources = {events: PluginTemplateNotice[]; variables: SharedVariable[]};

/** Both sides review a single event, including the saved fields the operator chose to leave alone. */
export function eventSettings({events, variables}: Sources, config: unknown) {
	const values = new Map(valuesOf(null, config));
	const saved = (field: string) => values.get(keyOf(null, field)) ?? null;
	const separate = saved(SEPARATE_MAINTENANCE) === true;
	const layout = saved(TEMPLATE) ?? DEFAULT_TEMPLATE;
	const defaults = initialChoices(events);
	const routes = choices(saved(PLUGIN_NOTIFICATIONS));
	const templates = pluginTemplates(saved(PLUGIN_TEMPLATES));

	function describe(event: PluginTemplateNotice, enabled = routes, wording = templates) {
		// The sample renders the current time. The source text is stable between preview and save.
		// The legacy fallback can expose its original text only through its static sample.
		const {sample, ...source} = event;
		const row = wording[event.key];
		const {text, wrapped} = decodeOverride(row?.override);
		return {
			...source, ...source.template === "{content}" && {sample},
			placeholders: Object.keys(event.fields).map(name => `{${variableName(name)}}`),
			savedRoute: enabled[event.key] ?? null, delivery: describeDelivery(event.key, enabled, defaults, separate),
			override: row ? {
				mode: wrapped ? "body" : "full", text, schema: row.schema,
				compatible: fitsEvent(row, pluginSchema(event.fields)),
			} : null,
		};
	}
	function review(event: PluginTemplateNotice) {
		const before = describe(event);
		const fingerprint = hash("sha256", JSON.stringify({before, layout, separate, variables}));
		return {key: event.key, fingerprint};
	}
	return {events, variables, layout, separate, saved, routes, templates, describe, review};
}
