import {MessageTemplate} from "../lib/messages.js";
import {fieldKey, fitsSchema, pluginSchema, pluginValues, validatePluginTemplate} from "../lib/pluginTemplates.js";
import {exampleMessage, sampleInstance, sampleValues} from "../lib/samples.js";
import {decodeOverride} from "../lib/templateMode.js";
import {eventVariables, type TemplateKind} from "../lib/templates.js";
import type {PluginTemplateNotice} from "../index.js";
import {DiscordLine} from "./DiscordLine.js";
import type {PreviewProps} from "./TestDialog.js";

export type Samples = Pick<PreviewProps, "templates" | "events" | "pluginOverrides" | "pingMode" | "images"> & {
	template: string | null;
};
export type SampleEvent = TemplateKind | PluginTemplateNotice;

const options = {hostName: "Example host", instance: sampleInstance};

function sampleFormat(event: SampleEvent, props: Samples, shared: boolean) {
	const {template, templates, pluginOverrides} = props;
	if (typeof event === "string") {
		return MessageTemplate.forEvent(event, template, shared ? null : templates[event], {
			...options, values: sampleValues(event),
		});
	}
	const override = pluginOverrides?.[event.key];
	const valid = override && fitsSchema(override.schema, pluginSchema(event.fields))
		&& !validatePluginTemplate(decodeOverride(override.override).text, event.fields);
	return MessageTemplate.forPlugin(template, valid ? override.override : null, {
		...options, values: pluginValues(event.fields),
	});
}

export function sampleValue(event: SampleEvent, key: string) {
	if (typeof event !== "string") {
		const values = pluginValues(event.fields);
		return values[fieldKey(key, values)]?.label;
	}
	if (event === "CHAT" && key === "user") { return "Ada"; }
	return eventVariables(event, sampleValues(event))[key];
}

/** Settings and Templates share the same drafts and sample data, without provider calls. */
export function previewLine(event: SampleEvent, props: Samples, shared = false, key?: string) {
	const now = Math.floor(Date.now() / 1000);
	const format = sampleFormat(event, props, shared);
	const render = (model: MessageTemplate) => (typeof event === "string"
		? exampleMessage(event, undefined, model, now, props.pingMode)
		: model.render("Nauvis Hub", event.sample, now));
	const text = render(format);
	if (!key) { return {text}; }

	// Pick a separator absent from the rendered text, including literals and plugin values.
	let marker = "\uE000";
	while (text.includes(marker)) { marker += "\uE001"; }
	const field = typeof event === "string" ? key : fieldKey(key, pluginValues(event.fields));
	let tagged = render(format.markPreview(field, marker));
	// The default sentence already includes values such as the player and achievement.
	// Only look inside the generated sentence, never in an admin's literal wording.
	if (!tagged.includes(marker) && typeof event === "string" && key !== "content") {
		const sample = String(sampleValue(event, key) ?? "");
		// The default research sentence has words between the name and its level. Light up the name.
		const value = [sample, sample.replace(/ [\d,]+$/, "")].find(word => word && text.includes(word));
		if (value) {
			tagged = render(format.markPreview("content", marker)).split(marker)
				.map((part, i) => (i % 2 ? part.replaceAll(value, () => marker + value + marker) : part))
				.join("");
		}
	}
	if (!tagged.includes(marker) || tagged.replaceAll(marker, "") !== text) {
		return {text, attachment: event === "ACHIEVEMENT" && key === "achievement" && props.images !== undefined};
	}
	return {text: tagged, marker};
}

export type PreviewLine = ReturnType<typeof previewLine>;

export function PreviewMessage({event, samples}: {event: SampleEvent, samples: Samples}) {
	return <DiscordLine {...previewLine(event, samples)} />;
}
