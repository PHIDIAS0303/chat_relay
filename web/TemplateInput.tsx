import {useState} from "react";
import {BoldOutlined, ItalicOutlined, UndoOutlined} from "@ant-design/icons";
import {Button, Flex, Input, Radio, Select, Typography} from "antd";
import {DEFAULT_TEMPLATE, MAX_TEMPLATE_LENGTH} from "../index.js";
import {PING_LABELS, PING_MODES, type PingMode} from "../lib/pings.js";
import {validateTemplateOverride} from "../lib/messages.js";
import {previewEvents} from "../lib/samples.js";
import {TEMPLATES, type TemplateKind} from "../lib/templates.js";
import {styleContent} from "../lib/templateEditor.js";
import {ExtendedPreview} from "./ExtendedPreview.js";
import type {PreviewProps} from "./TestDialog.js";
import {TimestampGuide} from "./TimestampGuide.js";
import {useTemplateEditor} from "./useTemplateEditor.js";

const {Text} = Typography;
const labelOf = (kind: TemplateKind) => TEMPLATES[kind].label;

export interface TemplateFieldProps {
	/** The id of the text field, for its label. */
	id?: string;
	value: string;
	onOverride: (kind: TemplateKind, value: string) => void;
	onChange: (value: string) => void;
	disabled?: boolean;
	preview: PreviewProps;
	onPingChange: (mode: PingMode) => void;
}

/** Preview chat and notifications as the template changes. */
export function TemplateField({
	id, value: shared, onChange, disabled, preview, onPingChange, onOverride,
}: TemplateFieldProps) {
	const editor = useTemplateEditor(shared, onChange);
	const [event, setEvent] = useState<TemplateKind>("CHAT");
	const {templates} = preview;
	const invalid = previewEvents.find(({value}) => validateTemplateOverride(templates[value], value).problem);
	const {text, problem, clocks, repeated, unknown, hint} = editor;
	return <div className="cr-template">
		<Flex vertical gap="small">
			<Input.TextArea
				rows={2}
				spellCheck={false}
				ref={editor.input}
				id={id}
				value={text}
				maxLength={MAX_TEMPLATE_LENGTH}
				disabled={disabled}
				status={problem ? "error" : undefined}
				aria-invalid={Boolean(problem)}
				onFocus={editor.clearHint}
				onChange={e => editor.typeText(e.target.value)}
			/>
			{problem && <Text role="alert" type="danger">
				{problem} Preview uses the default template.
			</Text>}
			{!text && <Text type="secondary">Saving restores the default template.</Text>}
			{repeated.length > 0 && <Text type="warning">
				Repeated placeholders will repeat their values in Discord. Check {repeated.join(", ")}.
			</Text>}
			{unknown.length > 0 && <Text type="warning">
				Unknown placeholders appear as typed: {unknown.join(", ")}
			</Text>}
		</Flex>
		{invalid && <Text type="danger" role="alert">
			{labelOf(invalid.value)} template in Extended preview is invalid.{" "}
			{validateTemplateOverride(templates[invalid.value], invalid.value).problem}
		</Text>}
		<ExtendedPreview {...preview} template={editor.effective} event={event} invalid={Boolean(problem || invalid)}>
			<Flex align="center" wrap gap={6} className="cr-muted">
				{disabled ? "Placeholders" : "Insert"}
				{editor.fields.map(word => <Button size="small" key={word} disabled={disabled}
					onClick={() => editor.insert(word)}
				>{word}</Button>)}
				{!disabled && <Button size="small" className="cr-reset" icon={<UndoOutlined />}
					disabled={text === DEFAULT_TEMPLATE} onClick={editor.reset}
				>Reset template</Button>}
			</Flex>
			<Flex align="center" wrap gap={18} className="cr-modes cr-muted">
				<TimestampGuide disabled={disabled} insert={editor.insert}
					mode={clocks.custom ? null : clocks.mode} change={editor.changeClock} />
				<div className="cr-clock">
					<span className="cr-clock-label">Pings</span>
					<Radio.Group aria-label="Ping coordinates" size="small" disabled={disabled}
						value={preview.pingMode} onChange={e => onPingChange(e.target.value)}>
						{PING_MODES.map(mode => <Radio.Button key={mode} value={mode}>
							{PING_LABELS[mode]}
						</Radio.Button>)}
					</Radio.Group>
				</div>
			</Flex>
			{preview.pingMode === "map-preview" && <Text type="secondary">
				Atlas adds a 64 × 64 map for the first ping. Without an authorized map or file permissions,
				Discord shows coordinates only.
			</Text>}
			{hint && <Text role="status" type="secondary">{hint}</Text>}
			<Flex vertical gap="small" className="cr-event-template">
				<Flex align="center" wrap gap={6}>
					<label htmlFor="cr-template-event">Event template</label>
					<Select virtual={false} id="cr-template-event" value={event} onChange={setEvent}
						options={previewEvents.map(({value}) => ({
							value, label: labelOf(value) + (templates[value] ? " · Custom" : ""),
						}))} />
				</Flex>
				<EventTemplate key={event} event={event} value={templates[event]} shared={editor.effective}
					onChange={next => onOverride(event, next)} disabled={disabled} />
			</Flex>
		</ExtendedPreview>
	</div>;
}

function EventTemplate({event, value, shared, onChange, disabled}: {
	event: TemplateKind; value: string | null; shared: string; onChange: (value: string) => void; disabled?: boolean;
}) {
	const player = event === "CHAT";
	const label = labelOf(event);
	const editor = useTemplateEditor(value ?? "", onChange, event);
	const {text, problem, repeated, unknown, hint} = editor;
	const unstyled = disabled || Boolean(problem) || !(text || shared).includes("{content}");
	return <>
		<Flex align="center" wrap gap={6}>
			{editor.fields.map(word => <Button size="small" key={word} disabled={disabled}
				aria-label={`Insert ${word} in ${label.toLowerCase()}`} onClick={() => editor.insert(word)}
			>{word}</Button>)}
			{!player && <Flex gap={6}>
				<Button size="small" aria-label="Bold content" title="Bold content" icon={<BoldOutlined />}
					disabled={unstyled}
					onClick={() => editor.typeText(styleContent(text || shared, "**"))} />
				<Button size="small" aria-label="Italicize content" title="Italicize content" icon={<ItalicOutlined />}
					disabled={unstyled}
					onClick={() => editor.typeText(styleContent(text || shared, "_"))} />
			</Flex>}
			{!disabled && <Button size="small" className="cr-reset" disabled={!text}
				onClick={() => onChange("")}>Use message template</Button>}
		</Flex>
		<Input.TextArea rows={2} spellCheck={false} ref={editor.input} aria-label={`${label} template`}
			value={text} placeholder={`Uses ${shared}`}
			maxLength={MAX_TEMPLATE_LENGTH} disabled={disabled} aria-invalid={Boolean(problem)}
			status={problem ? "error" : undefined} onFocus={editor.clearHint}
			onChange={e => editor.typeText(e.target.value)} />
		<Text type="secondary">{player
			? "Applies to chat and /shout. Add {user} to separate the sender from {content}."
			: "Leave empty to use the shared template. This changes only the message format."}</Text>
		{repeated.length > 0 && <Text type="warning">
			Repeated placeholders will repeat their values in Discord. Check {repeated.join(", ")}.
		</Text>}
		{unknown.length > 0 && <Text type="warning">
			Unknown placeholders appear as typed: {unknown.join(", ")}
		</Text>}
		{hint && <Text role="status" type="secondary">{hint}</Text>}
	</>;
}
