import {MessageTemplate} from "../lib/messages.js";
import {fieldKey, fitsEvent, pluginSchema, pluginValues, validatePluginTemplate} from "../lib/pluginTemplates.js";
import {exampleMessage, previewCases, sampleInstance, sampleValues} from "../lib/samples.js";
import {decodeOverride, encodeOverride} from "../lib/templateMode.js";
import {descriptor} from "../lib/events/catalog.js";
import {editableBody, type TemplateKind} from "../lib/templates.js";
import type {PluginTemplateNotice} from "../index.js";
import {DiscordLine} from "./DiscordLine.js";
import type {PreviewProps} from "./TestDialog.js";

type Drafts = "templates" | "events" | "variables" | "pluginOverrides" | "pingMode" | "images";
export type Samples = Pick<PreviewProps, Drafts> & {
	template: string | null;
};
export type SampleEvent = TemplateKind | PluginTemplateNotice;

function sampleFormat(
	event: SampleEvent, props: Samples, shared: boolean, example?: ReturnType<typeof previewCases>[number]["example"],
) {
	const {template, templates, pluginOverrides, variables} = props;
	const examples = Object.fromEntries(variables.map(item => [item.name, item.example]));
	const options = {hostName: "Example host", instance: {...sampleInstance, examples}, mode: "preview" as const};
	if (typeof event === "string") {
		const format = MessageTemplate.forEvent(event, template, shared ? null : templates[event], {
			...options, values: sampleValues(event, undefined, example),
		});
		return {format};
	}
	const override = pluginOverrides?.[event.key];
	const valid = !shared && override && fitsEvent(override, pluginSchema(event.fields))
		&& !validatePluginTemplate(decodeOverride(override.override).text, event.fields);
	const context = {...options, values: pluginValues(event.fields)};
	const format = MessageTemplate.forPlugin(template, valid ? override.override : null, context);
	// A controller's sample has a fixed timestamp. Rebuild both copies with the same clock when the source is known.
	const source = event.template && event.template !== "{content}"
		? MessageTemplate.forPlugin("{content}", event.template, context) : undefined;
	return {format, source, inherited: !valid};
}

export function sampleValue(event: SampleEvent, key: string) {
	if (typeof event !== "string") {
		const values = pluginValues(event.fields);
		return values[fieldKey(key, values)]?.label;
	}
	return descriptor(event).fields[key]?.example;
}

/** Settings and Templates share the same drafts and sample data, without provider calls. */
export function previewLine(event: SampleEvent, props: Samples, shared = false, key?: string) {
	const now = Math.floor(Date.now() / 1000);
	const {format, source, inherited} = sampleFormat(event, props, shared);
	const render = (model: MessageTemplate, original = source) => {
		if (typeof event === "string") { return exampleMessage(event, undefined, model, now, props.pingMode); }
		const content = original?.render("Nauvis Hub", "", now) ?? event.sample;
		return model.renderPlugin("Nauvis Hub", content, now);
	};
	const text = render(format);
	if (!key) { return {text}; }

	// Pick a separator absent from the rendered text, including literals and plugin values.
	let marker = "\uE000";
	while (text.includes(marker)) { marker += "\uE001"; }
	const field = typeof event === "string" ? key : fieldKey(key, pluginValues(event.fields));
	let tagged = render(format.markPreview(field, marker), inherited ? source?.markPreview(field, marker) : source);
	// Mark substitutions in inherited wording without ever changing a saved template.
	if (typeof event === "string" && !shared && !props.templates[event]
		&& (key !== "content" || descriptor(event).binding.type === "chat")) {
		const override = encodeOverride(editableBody(event, props.template), true);
		const body = sampleFormat(event, {...props, templates: {...props.templates, [event]: override}}, false).format;
		const marked = render(body.markPreview(field, marker));
		if (marked.replaceAll(marker, "") === text) { tagged = marked; }
	}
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
		const media = typeof event === "string" && descriptor(event).capabilities.presentation;
		return {text, attachment: Boolean(media && key === media.field && props.images !== undefined)};
	}
	return {text: tagged, marker};
}

export type PreviewLine = ReturnType<typeof previewLine>;

export function AdditionalPreviews({kind, samples}: {kind: TemplateKind, samples: Samples}) {
	const now = Math.floor(Date.now() / 1000);
	return previewCases(kind, samples.templates[kind]).map(({label, example}) => {
		const {format} = sampleFormat(kind, samples, false, example);
		const text = exampleMessage(kind, undefined, format, now, samples.pingMode, example);
		return <div key={label} className="cr-message" role="group" aria-label={label}>
			<small className="cr-muted">{label}</small>
			<div>{text ? <DiscordLine text={text} /> : <em>No message</em>}</div>
		</div>;
	});
}

export function PreviewMessage({event, samples}: {event: SampleEvent, samples: Samples}) {
	return <DiscordLine {...previewLine(event, samples)} />;
}
