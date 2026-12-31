import {useLayoutEffect, useRef, useState} from "react";
import {
	ArrowLeftOutlined, BoldOutlined, CodeOutlined, InfoCircleOutlined, ItalicOutlined, UndoOutlined,
} from "@ant-design/icons";
import {Button, Flex, Input, Modal, Radio, Switch, Tooltip, Typography} from "antd";
import {DEFAULT_TEMPLATE, MAX_TEMPLATE_LENGTH, type BotStatus} from "../index.js";
import {GuidePopup} from "./ImageExport.js";
import {PING_LABELS, PING_MODES, showsCoordinates, type PingMode} from "../lib/pings.js";
import {catalog} from "../lib/events/catalog.js";
import {BASE_VARIABLES} from "../lib/baseVariables.js";
import {variableKey} from "../lib/templateEditor.js";
import {validateTemplate} from "../lib/messages.js";
import {
	fitsEvent, ownVariables, PLUGIN_TEMPLATES, pluginSchema, pluginValues, validatePluginTemplate, variableName,
} from "../lib/pluginTemplates.js";
import {decodeOverride, encodeOverride} from "../lib/templateMode.js";
import {editableBody, type TemplateKind} from "../lib/templates.js";
import {DiscordLine} from "./DiscordLine.js";
import {previewLine, sampleValue} from "./PreviewMessage.js";
import {ExtendedPreview} from "./ExtendedPreview.js";
import {editorItems, TemplateIcon, TemplatePicker, type EditorItem} from "./TemplatePicker.js";
import type {PreviewProps} from "./TestDialog.js";
import {TimestampGuide} from "./TimestampGuide.js";
import {PING_MAPS} from "../lib/settings.js";
import type {RelaySettings} from "./useRelaySettings.js";
import type {TemplateStatus} from "./useTemplateStatus.js";
import {useTemplateEditor} from "./useTemplateEditor.js";
import "./TemplateInput.css";

const {Text} = Typography;
interface TemplateFieldProps {
	active: boolean;
	statuses: ReadonlyMap<string, TemplateStatus>;
	value: string;
	event: string;
	choose: (key: string) => void;
	onOverride: (kind: TemplateKind, value: string) => void;
	onChange: (value: string) => void;
	disabled: boolean;
	preview: PreviewProps;
	onPingChange: (mode: PingMode) => void;
	settings: RelaySettings;
	bot: BotStatus | null;
	state: "loading" | "failed" | "ready";
	retry: () => void;
}

function currentValue(item: EditorItem, {value, preview}: TemplateFieldProps) {
	if (!item.id) { return {text: value, wrapped: false}; }
	const raw = item.kind ? preview.templates[item.kind] : preview.pluginOverrides?.[item.id]?.override;
	return decodeOverride(raw ?? null);
}

function problemOf(item: EditorItem, props: TemplateFieldProps) {
	const {text} = currentValue(item, props);
	if (item.plugin) { return validatePluginTemplate(text, item.plugin.fields); }
	if (item.kind || !item.id) { return validateTemplate(text, item.kind).problem; }
}

function updateOverride(props: TemplateFieldProps, item: EditorItem, text: string, wrapped: boolean) {
	if (!item.id) { props.onChange(text); return; }
	const override = encodeOverride(text, wrapped);
	if (item.kind) { props.onOverride(item.kind, override); return; }
	const next = {...props.preview.pluginOverrides};
	if (override && item.plugin) {
		next[item.id] = {schema: pluginSchema(item.plugin.fields), override};
	} else {
		delete next[item.id];
	}
	const entries = Object.keys(next).sort().map(key => [key, next[key]]);
	props.settings.set(null, PLUGIN_TEMPLATES, entries.length ? JSON.stringify(Object.fromEntries(entries)) : null);
}

type Editor = ReturnType<typeof useTemplateEditor>;

interface HighlightProps {
	unused?: string;
	content?: string;
	highlight: (key?: string) => void;
}

function tokens(text: string, current: EditorItem, shared: PreviewProps["variables"]) {
	const allowed = new Set([...BASE_VARIABLES.keys(), ...current.fields, ...shared.map(item => item.name)]);
	return [...text.matchAll(/\{[\w.]+(?::\w)?\}/g)].flatMap(match => {
		const key = variableKey(match[0], Boolean(current.plugin));
		if (!key || !allowed.has(key) || (match[0].startsWith("{plugin.") && !current.plugin)) { return []; }
		return [{word: match[0], start: match.index, key}];
	});
}

/** Mirror the native textarea so typing, selection, IME and undo stay browser-owned. */
function TemplateText({editor, current, shared, focus, disabled, invalid, highlight}: {
	editor: Editor, current: EditorItem, shared: PreviewProps["variables"], focus: boolean, disabled: boolean,
	invalid: boolean, highlight: HighlightProps["highlight"],
}) {
	const mirror = useRef<HTMLDivElement>(null);
	const {text, input} = editor;
	useLayoutEffect(() => {
		const area = input.current?.resizableTextArea?.textArea;
		const copy = mirror.current;
		if (!area || !copy) { return; }
		const sync = () => {
			copy.style.width = `${area.clientWidth}px`;
			copy.style.height = `${area.clientHeight}px`;
			copy.scrollTop = area.scrollTop;
			copy.scrollLeft = area.scrollLeft;
		};
		sync();
		const resize = new ResizeObserver(sync);
		resize.observe(area);
		area.addEventListener("scroll", sync);
		return () => { resize.disconnect(); area.removeEventListener("scroll", sync); };
	}, [input, text]);
	const parts = [];
	let end = 0;
	for (const {word, start, key} of tokens(text, current, shared)) {
		parts.push(text.slice(end, start), <span key={start} data-field={key}>{word}</span>);
		end = start + word.length;
	}
	parts.push(text.slice(end), "\u200b");
	const hovered = useRef<string | undefined>(undefined);
	function hover(key?: string) {
		if (hovered.current !== key) { hovered.current = key; highlight(key); }
	}
	return <div className="cr-template-text">
		<Input.TextArea rows={3} spellCheck={false} autoFocus={focus} ref={input} id="cr-template"
			aria-label={current.id ? `${current.label} template` : "Message template"}
			value={text} placeholder={current.id ? "Use the default message" : DEFAULT_TEMPLATE}
			maxLength={MAX_TEMPLATE_LENGTH} disabled={disabled} aria-invalid={invalid}
			status={invalid ? "error" : undefined} onFocus={editor.clearHint}
			onChange={e => { hover(); editor.typeText(e.target.value); }}
			onMouseLeave={() => hover()} onScroll={() => hover()}
			onMouseMove={({clientX, clientY}) => {
				for (const span of mirror.current?.querySelectorAll("span") ?? []) {
					for (const rect of span.getClientRects()) {
						if (clientX >= rect.left && clientX < rect.right
							&& clientY >= rect.top && clientY < rect.bottom) {
							hover(span.dataset.field);
							return;
						}
					}
				}
				hover();
			}} />
		<div className="cr-template-mirror" ref={mirror} aria-hidden="true">{parts}</div>
	</div>;
}

function Variables({current, editor, disabled, unused, content, highlight, shared}: HighlightProps & {
	current: EditorItem, editor: Editor, disabled: boolean, shared: PreviewProps["variables"],
}) {
	const event = current.plugin ?? current.kind ?? "JOIN";
	const used = new Set(tokens(editor.text, current, shared).map(token => token.key));
	const show = (key: string) => ({
		"aria-pressed": used.has(key),
		onMouseEnter: () => highlight(key), onMouseLeave: () => highlight(),
		onFocus: () => highlight(key), onBlur: () => highlight(),
	});
	const [more, setMore] = useState(false);
	const [selected, setSelected] = useState("");
	const custom = current.plugin ? current.fields : [];
	const words = current.plugin ? ["content"] : [...current.fields, "content"];
	if (!current.id) { words.push("instance_name", "datetime"); }
	const others = [...BASE_VARIABLES].map(([key, {example}]) => ({name: key, example})).concat(shared)
		.filter(item => !words.includes(item.name) && !custom.includes(item.name));
	const name = (word: string) => (current.id ? `Insert ${word} in ${current.label.toLowerCase()}` : word);
	function button(key: string) {
		const word = `{${key}}`;
		const value = sampleValue(event, key) ?? BASE_VARIABLES.get(key)?.example;
		const tip = key === "content" && content ? <DiscordLine text={content} /> : String(value ?? "");
		return <Tooltip key={word} open={unused === key} title={tip}>
			<Button size="small" disabled={disabled} {...show(key)}
				aria-label={name(word)} onClick={() => editor.insert(word, true)}>{word}</Button>
		</Tooltip>;
	}
	return <>
		{custom.length > 0 && <Flex role="group" aria-label="Custom variables"
			align="center" wrap gap={7} className="cr-variables">
			<span className="cr-muted">Custom variables</span>
			{custom.map(button)}
		</Flex>}
		<Flex role="group" aria-label="Variables" align="center" wrap gap={7} className="cr-variables">
			<span className="cr-muted">Variables</span>
			{words.map(button)}
			<Button type="link" size="small" onClick={() => setMore(true)}>More variables…</Button>
		</Flex>
		<Modal title="More variables" open={more} onCancel={() => { highlight(); setMore(false); }}
			footer={null} focusTriggerAfterClose={false}
			afterClose={() => { if (selected) { editor.insert(selected, true); setSelected(""); } }}>
			{others.map(({name: key, example}) => {
				const word = `{${key}}`;
				return <Button key={word} type="text" block className="cr-variable-choice" {...show(key)}
					aria-label={name(word)} disabled={disabled}
					onClick={() => { highlight(); setSelected(word); setMore(false); }}>
					<code>{word}</code><span className="cr-muted">{example}</span>
				</Button>;
			})}
		</Modal>
	</>;
}

function ChatPings({preview, onPingChange, disabled, settings}: TemplateFieldProps) {
	const mode = showsCoordinates(preview.pingMode) ? "coordinates" : preview.pingMode;
	return <div className="cr-clock">
		<div className="cr-clock-label">Pings
			<GuidePopup className="cr-info" name="About GPS pings"
				title="To show coordinates without a map, choose Coordinates and turn Map off.">
				<InfoCircleOutlined />
			</GuidePopup>
		</div>
		<Radio.Group aria-label="Ping coordinates" size="small" disabled={disabled}
			value={mode} onChange={e => onPingChange(e.target.value)}>
			{PING_MODES.filter(value => value !== "map-preview").map(value => (
				<Radio.Button key={value} value={value}>{PING_LABELS[value]}</Radio.Button>
			))}
		</Radio.Group>
		<label className="cr-clock-label cr-map-toggle">Map
			<Switch aria-label="Map" size="small" disabled={disabled || mode !== "coordinates"}
				checked={mode === "coordinates" && preview.pingMaps}
				onChange={value => settings.set(null, PING_MAPS, value)} />
		</label>
		{mode === "coordinates" && preview.atlasShare === false
			&& <small className="cr-muted">Coordinates only. Ask an operator to set up an Atlas share for chat.</small>}
		{mode === "coordinates" && preview.atlasShare === null
			&& <small className="cr-muted">Couldn’t check the Atlas share. Maps require an approved share.</small>}
	</div>;
}

function TextTools({editor, disabled}: {editor: Editor, disabled: boolean}) {
	return <Flex align="center" gap={6}>
		<Button size="small" aria-label="Bold content" title="Bold selection or content" icon={<BoldOutlined />}
			disabled={disabled} onClick={() => editor.emphasize("**")} />
		<Button size="small" aria-label="Italicize content" title="Italicize selection or content"
			icon={<ItalicOutlined />}
			disabled={disabled} onClick={() => editor.emphasize("_")} />
		<Button size="small" aria-label="Inline code" title="Inline code (backticks)" icon={<CodeOutlined />}
			disabled={disabled} onClick={() => editor.emphasize("`")} />
		<span className="cr-muted">{editor.text.length} / {MAX_TEMPLATE_LENGTH}</span>
	</Flex>;
}

function EditorWarnings({editor, current, problem, shared}: {
	editor: Editor, current: EditorItem, problem?: string, shared?: PreviewProps["variables"],
}) {
	const {text, repeated, unknown, hint} = editor;
	const {label, plugin} = current;
	// A saved template can still name a plugin's variable in full.
	const known = plugin ? current.fields.flatMap(name => [name, `plugin.${name}`]) : current.fields;
	const missing = unknown.filter(word => !known.includes(word.slice(1, -1)));
	const absent = shared ? [...new Set(text.match(/\{(?!plugin\.)[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\}/g) ?? [])]
		.filter(word => !shared.some(item => word === `{${item.name}}`)) : [];
	const own = plugin ? ownVariables(text, pluginValues(plugin.fields)) : text;
	const duplicates = plugin ? Object.keys(plugin.fields).filter(name => own.split(`{plugin.${name}}`).length > 2)
		.map(name => `{${variableName(name)}}`) : [];
	const repeatedFields = [...repeated, ...duplicates];
	return <>
		{problem && <Text role="alert" type="danger">{label} template is invalid. {problem}</Text>}
		{repeatedFields.length > 0 && <Text type="warning">
			Repeated placeholders will repeat their values in Discord. Check {repeatedFields.join(", ")}.
		</Text>}
		{missing.length > 0 && <Text type="warning">Unknown placeholders appear as typed: {missing.join(", ")}</Text>}
		{absent.length > 0 && <Text type="warning">
			No loaded plugin offers {absent.join(", ")}. Discord shows a blank.
		</Text>}
		{hint && <Text role="status" type="secondary">{hint}</Text>}
	</>;
}

function TemplateHelp({id}: {id: string}) {
	const event = catalog.registry.describe(id);
	const help = event?.capabilities.help;
	const text = help === "description" ? event?.description : help;
	if (id && !text) { return null; }
	return <span className="cr-muted">{text ?? "Changes apply to every event using this layout."}</span>;
}

/**
 * Empty text has no stored layout choice. Keep it while an admin clears a saved message to type another.
 * Once the empty text is saved or the edit is reverted, the event has its default again.
 */
function useLayoutChoice({text, wrapped}: {text: string, wrapped: boolean}, edited: boolean) {
	const [cleared, setCleared] = useState(true);
	if (!edited && !cleared) { setCleared(true); }
	const keepChoice = (next: string, wrap: boolean) => setCleared(next ? true : wrap);
	return {original: text, wrapped: text ? wrapped : cleared, keepChoice};
}

function defaultBody(current: EditorItem, cleared: boolean, layout: string) {
	if (cleared) { return ""; }
	if (current.kind) { return editableBody(current.kind, validateTemplate(layout).effective); }
	return current.plugin?.template ?? "";
}

function MessageEditor({current, props, editLayout, back, focus, highlight, unused, content}: HighlightProps & {
	current: EditorItem, props: TemplateFieldProps, editLayout: () => void, back?: () => void, focus: boolean,
}) {
	const {original, wrapped, keepChoice} = useLayoutChoice(currentValue(current, props), current.edited);
	const {id, label, plugin} = current;
	const disabled = props.disabled || Boolean(plugin && props.state !== "ready");
	const saved = props.preview.pluginOverrides?.[id];
	const changed = plugin && saved && !fitsEvent(saved, pluginSchema(plugin.fields));
	const [cleared, setCleared] = useState(false);
	// Saving a cleared override restores the inherited wording, even without switching events.
	useLayoutEffect(() => { setCleared(false); }, [current.saved, props.settings.draftId]);
	const update = (value: string, wrap = wrapped) => {
		if (disabled) { return; }
		setCleared(!value);
		keepChoice(value, wrap);
		// Typing the default with the shared layout restores inheritance, just like Restore default.
		const inherited = id && wrap && value === defaultBody(current, false, props.value);
		updateOverride(props, current, inherited ? "" : value, wrap);
	};
	const displayed = original || defaultBody(current, cleared, props.value);
	const editor = useTemplateEditor(displayed, update, current.kind, Boolean(plugin));
	const {text, clocks} = editor;
	const problem = problemOf(current, props);
	return <section className="cr-panel cr-template">
		<div className="cr-between">
			<h3><TemplateIcon id={id} />{label}</h3>
			{!props.disabled && <Button size="small" type="link" icon={<UndoOutlined />}
				disabled={disabled || (id ? !original && !cleared : text === DEFAULT_TEMPLATE)}
				onClick={() => { update(id ? "" : DEFAULT_TEMPLATE, true); setCleared(false); }}>
				{id ? "Restore default" : "Reset layout"}
			</Button>}
		</div>
		{back && <Button type="link" className="cr-inline-link" icon={<ArrowLeftOutlined />} onClick={back}>
			Back to event
		</Button>}
		{changed && <Text type="warning">
			The plugin’s fields changed. The preview uses its default until you review and edit this template.
			{!problem && <Button type="link" disabled={disabled}
				onClick={() => updateOverride(props, current, text, wrapped)}>
				Use this template
			</Button>}
		</Text>}
		{id && <div className="cr-wrap">
			<div className="cr-between">
				<label><Switch aria-label="Use shared layout" checked={wrapped} disabled={disabled || !text}
					onChange={next => update(text, next)} /> Use shared layout</label>
				<Button size="small" className="cr-inline-link" type="link" onClick={editLayout}>Edit layout</Button>
			</div>
			{wrapped && <code>{validateTemplate(props.value).effective.split(/(\{content\})/).map((part, i) => (
				part === "{content}" ? <mark key={i}>{part}</mark> : part
			))}</code>}
		</div>}
		<div className="cr-field">
			<div className="cr-between">
				<label htmlFor="cr-template">{id ? "Message" : "Message template"}</label>
				<TextTools editor={editor} disabled={disabled} />
			</div>
			<TemplateText editor={editor} current={current} shared={props.preview.variables} focus={focus}
				disabled={disabled} invalid={Boolean(problem)} highlight={highlight} />
		</div>
		<EditorWarnings editor={editor} current={current} problem={problem}
			shared={props.state === "ready" ? props.preview.variables : undefined} />
		<Variables current={current} editor={editor} disabled={disabled} shared={props.preview.variables}
			unused={unused} content={content} highlight={highlight} />
		<TemplateHelp id={id} />
		{!id && <div className="cr-modes"><TimestampGuide disabled={disabled} insert={editor.insert}
			mode={clocks.custom ? null : clocks.mode} change={editor.changeClock} /></div>}
		{catalog.registry.describe(id)?.binding.type === "chat" && <div className="cr-modes cr-ping-options">
			<ChatPings {...props} />
		</div>}
	</section>;
}

/** A saved template stays when its plugin is gone. Its fields are unknown, so it can only be removed. */
function MissingPlugin({current, props}: {current: EditorItem, props: TemplateFieldProps}) {
	const {text} = currentValue(current, props);
	const ready = props.state === "ready";
	return <section className="cr-panel">
		<h3>{current.label}</h3>
		<p>{ready ? "This plugin event is no longer registered." : "Plugin details unavailable."}
			{" "}{text ? "Your template is preserved." : "Its saved template is removed when you apply."}</p>
		{text && <code>{text}</code>}
		{text && ready && !props.disabled && <div>
			<Button danger size="small" onClick={() => updateOverride(props, current, "", true)}>
				Remove saved template
			</Button>
		</div>}
	</section>;
}

export function TemplateField(props: TemplateFieldProps) {
	const {event, preview, value, choose, state} = props;
	const [back, setBack] = useState("");
	// These buttons disappear with the editor they are in, so the next one takes the focus.
	const [focus, setFocus] = useState(false);
	const [hover, setHover] = useState<{id: string, key?: string}>();
	const samples = {...preview, template: validateTemplate(value).effective};
	const items = editorItems(props.settings, preview);
	const current = items.find(item => item.id === event) ?? items[0];
	const invalid = items.find(item => (!item.plugin || item.dirty) && problemOf(item, props));
	const available = !current.id || current.kind || current.plugin;
	const active = hover?.id === current.id ? hover.key : undefined;
	const example = current.plugin ?? current.kind ?? "JOIN";
	const line = previewLine(example, samples, !current.id, active);
	const content = active === "content" && !line.marker
		? previewLine(example, {...samples, pluginOverrides: {}, template: "{content}"}, true).text : undefined;
	const pick = (key: string, focusField = false) => { setBack(""); setFocus(focusField); choose(key); };
	return <div className="cr-template-grid">
		{/* Returning from a notification pencil must not hide its event behind a prior search. */}
		{props.active && <TemplatePicker items={items} current={current} choose={pick} statuses={props.statuses} />}
		<div className="cr-template-stack">
			{state === "failed" && <Text role="alert" type="warning">
				Couldn’t load plugin events. Plugin templates are read-only until the controller responds.{" "}
				<Button type="link" size="small" className="cr-inline-link" onClick={props.retry}
					aria-label="Retry loading plugin events">Retry</Button>
			</Text>}
			{state === "loading" && current.plugin && <Text role="status">Refreshing plugin events…</Text>}
			{invalid && invalid !== current && <Text role="alert" type="danger">
				{invalid.label} template is invalid.{" "}
				<Button type="link" onClick={() => pick(invalid.id)}>Open template</Button>
			</Text>}
			{available && <MessageEditor key={current.id} current={current} props={props}
				unused={line.marker || line.attachment ? undefined : active} content={content}
				highlight={key => setHover(key ? {id: current.id, key} : undefined)}
				focus={focus} editLayout={() => { setBack(current.id); setFocus(true); choose(""); }}
				back={!current.id && back ? () => pick(back, true) : undefined} />}
			{!available && <MissingPlugin current={current} props={props} />}
			{available && <ExtendedPreview {...samples} current={current} bot={props.bot}
				line={line} invalid={Boolean(invalid)} />}
		</div>
	</div>;
}
