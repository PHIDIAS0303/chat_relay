import type {Ctl} from "@clusterio/ctl";
import {Command, CommandError, CommandTree, ControllerConfigGetRequest} from "@clusterio/lib";
import {DEFAULT_TEMPLATE} from "../../index.js";
import {PluginTemplateSourcesRequest, type PluginTemplateNotice} from "../notices.js";
import {
	choices, describeDelivery, initialChoices, PLUGIN_NOTIFICATIONS, type Choices,
} from "../pluginSettings.js";
import {
	fitsEvent, PLUGIN_TEMPLATES, pluginSchema, pluginTemplates, validatePluginTemplate, variableName,
	type PluginTemplates,
} from "../pluginTemplates.js";
import {keyOf, SEPARATE_MAINTENANCE, TEMPLATE, valuesOf} from "../settings.js";
import {templateRequest} from "../settingsSave.js";
import {decodeOverride, encodeOverride} from "../templateMode.js";
import {applyOption, reviewed, show, writeOnce} from "./review.js";

async function load(ctl: Ctl) {
	const {events, variables} = await ctl.send(new PluginTemplateSourcesRequest());
	const config = await ctl.send(new ControllerConfigGetRequest());
	const values = new Map(valuesOf(null, config));
	const saved = (field: string) => values.get(keyOf(null, field)) ?? null;
	const separate = saved(SEPARATE_MAINTENANCE) === true;
	const layout = saved(TEMPLATE) ?? DEFAULT_TEMPLATE;
	const defaults = initialChoices(events);
	const routes = choices(saved(PLUGIN_NOTIFICATIONS));
	const templates = valid(() => pluginTemplates(saved(PLUGIN_TEMPLATES)));

	function describe(event: PluginTemplateNotice, enabled = routes, wording = templates) {
		const row = wording[event.key];
		const {text, wrapped} = decodeOverride(row?.override);
		return {
			...event, placeholders: Object.keys(event.fields).map(name => `{${variableName(name)}}`),
			savedRoute: enabled[event.key] ?? null, delivery: describeDelivery(event.key, enabled, defaults, separate),
			override: row ? {
				mode: wrapped ? "body" : "full", text, schema: row.schema,
				compatible: fitsEvent(row, pluginSchema(event.fields)),
			} : null,
		};
	}
	return {events, variables, layout, separate, saved, routes, templates, describe};
}

function valid<T>(read: () => T) {
	try {
		return read();
	} catch (error) {
		throw new CommandError(error instanceof Error ? error.message : "Invalid plugin settings");
	}
}

interface Edit {
	event: string;
	body?: string;
	full?: string;
	reset?: boolean;
	route?: string;
	apply?: string;
}

function changeRoute(route: string, separate: boolean): Choices[string] {
	if (route === "regular" || route === "off") { return {enabled: route === "regular", maintenance: false}; }
	if (route !== "maintenance" && route !== "both") {
		throw new CommandError("Choose off, regular, maintenance or both");
	}
	if (!separate) { throw new CommandError("Enable separate maintenance channels before choosing this route"); }
	return {enabled: true, maintenance: true, ...route === "both" && {both: true}};
}

function editTemplate(templates: PluginTemplates, event: PluginTemplateNotice, edit: Edit) {
	const next = {...templates};
	if (edit.reset) {
		delete next[event.key];
	} else {
		const text = edit.body ?? edit.full;
		if (typeof text !== "string" || !text) { throw new CommandError("Enter a message or use --reset"); }
		const problem = validatePluginTemplate(text, event.fields);
		if (problem) { throw new CommandError(problem); }
		next[event.key] = {schema: pluginSchema(event.fields), override: encodeOverride(text, edit.body !== undefined)};
	}
	return valid(() => pluginTemplates(next));
}

async function set(edit: Edit, ctl: Ctl) {
	const modes = Number(edit.body !== undefined) + Number(edit.full !== undefined) + Number(Boolean(edit.reset));
	if (modes > 1 || (!modes && edit.route === undefined)) {
		throw new CommandError("Choose one of --body, --full or --reset, or set --route");
	}
	const {events, variables, layout, separate, saved, routes, templates, describe} = await load(ctl);
	const event = events.find(entry => entry.key === edit.event);
	if (!event) { throw new CommandError("Plugin event not found. Check events list."); }
	const fields: Record<string, string | Choices> = {};
	const next = {...routes};
	if (edit.route !== undefined) {
		next[event.key] = changeRoute(edit.route, separate);
		valid(() => choices(next));
		fields[PLUGIN_NOTIFICATIONS] = {[event.key]: next[event.key]};
	}
	const wording = modes ? editTemplate(templates, event, edit) : templates;
	if (modes) { fields[PLUGIN_TEMPLATES] = JSON.stringify(wording); }

	// The review covers only this event. The dashboard's conditional save merges edits to other events.
	const change = {
		action: "events set", layout, separate, variables,
		before: describe(event), after: describe(event, next, wording),
	};
	if (!reviewed(ctl, edit.apply, change)) { return; }
	const request = templateRequest(fields, (_, field) => saved(field))!;
	await writeOnce("Check events list", () => ctl.send(request));
	show(ctl, {applied: true, event: event.key, after: change.after});
}

export const eventCommands = new CommandTree({name: "events", description: "Plugin event templates and delivery"});
eventCommands.add(new Command({
	definition: ["list", "List installed plugin events, fields, defaults, saved templates and delivery"],
	handler: async (_, ctl: Ctl) => {
		const {events, variables, layout, separate, describe} = await load(ctl);
		show(ctl, {layout, separate, variables, events: events.map(event => describe(event))});
	},
}));
eventCommands.add(new Command({
	definition: ["set <event>", "Preview one plugin event edit, then apply the reviewed change", y => {
		y.positional("event", {type: "string", describe: "Event key from events list, in plugin.event form"});
		y.option("body", {type: "string", nargs: 1, describe: "Message body inside the shared layout"});
		y.option("full", {type: "string", nargs: 1, describe: "Full message without the shared layout"});
		y.option("reset", {type: "boolean", describe: "Restore this event’s default template"});
		y.option("route", {type: "string", nargs: 1, describe: "off, regular, maintenance or both"});
		applyOption(y);
	}],
	handler: set,
}));
