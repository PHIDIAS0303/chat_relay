import type {Ctl} from "@clusterio/ctl";
import {Command, CommandError, CommandTree, ControllerConfigGetRequest} from "@clusterio/lib";
import {eventSettings} from "../eventReview.js";
import {PluginTemplateSourcesRequest, type PluginTemplateNotice} from "../notices.js";
import {choices, PLUGIN_NOTIFICATIONS, type Choices} from "../pluginSettings.js";
import {
	PLUGIN_TEMPLATES, pluginSchema, pluginTemplates, validatePluginTemplate, type PluginTemplates,
} from "../pluginTemplates.js";
import {controllerSettingsRequest} from "../settingsSave.js";
import {encodeOverride} from "../templateMode.js";
import {applyOption, reviewed, show, writeOnce} from "./review.js";

async function load(ctl: Ctl) {
	const sources = await ctl.send(new PluginTemplateSourcesRequest());
	const config = await ctl.send(new ControllerConfigGetRequest());
	return valid(() => eventSettings(sources, config));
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
	const {events, variables, layout, separate, saved, routes, templates, describe, review} = await load(ctl);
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
	const request = controllerSettingsRequest(fields, (_, field) => saved(field))!;
	request.eventReview = review(event);
	await writeOnce("Check events list", () => ctl.send(request));
	show(ctl, {applied: true, event: event.key, after: change.after});
}

export const eventCommands = new CommandTree({name: "events", description: "Plugin event templates and delivery"});
eventCommands.add(new Command({
	definition: ["list", "List installed plugin events, fields, defaults, saved templates and delivery"],
	handler: async (_, ctl: Ctl) => {
		const {events, variables, layout, separate, describe} = await load(ctl);
		show(ctl, {
			layout, separate, variables, events: events.map(event => ({...describe(event), sample: event.sample})),
		});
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
