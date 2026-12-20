import {UndoOutlined} from "@ant-design/icons";
import {Button, Flex, Input, Radio, Typography} from "antd";
import {DEFAULT_TEMPLATE, MAX_TEMPLATE_LENGTH} from "../index.js";
import {PING_LABELS, PING_MODES, type PingMode} from "../lib/pings.js";
import {FIELDS} from "../lib/templateEditor.js";
import {ExtendedPreview} from "./ExtendedPreview.js";
import type {PreviewProps} from "./TestDialog.js";
import {TimestampGuide} from "./TimestampGuide.js";
import {useTemplateEditor} from "./useTemplateEditor.js";

const {Text} = Typography;

export interface TemplateFieldProps {
	/** The id of the text field, for its label. */
	id?: string;
	value: string;
	onChange: (value: string) => void;
	disabled?: boolean;
	preview: PreviewProps;
	onPingChange: (mode: PingMode) => void;
}

/** Preview chat and notifications as the template changes. */
export function TemplateField({
	id, value, onChange, disabled, preview, onPingChange,
}: TemplateFieldProps) {
	const editor = useTemplateEditor(value, onChange);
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
				onChange={event => editor.typeText(event.target.value)}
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
		<ExtendedPreview {...preview} template={editor.effective} invalid={Boolean(problem)}>
			<Flex align="center" wrap gap={6} className="cr-muted">
				{disabled ? "Placeholders" : "Insert"}
				{FIELDS.map(word => <Button size="small" key={word} disabled={disabled}
					onClick={() => editor.insert(word)}
				>{word}</Button>)}
				<TimestampGuide disabled={disabled} insert={editor.insert}
					mode={clocks.custom ? null : clocks.mode} change={editor.changeClock} />
				<div className="cr-clock">
					<span className="cr-clock-label">Pings</span>
					<Radio.Group aria-label="Ping coordinates" size="small" disabled={disabled}
						value={preview.pingMode} onChange={event => onPingChange(event.target.value)}>
						{PING_MODES.map(mode => <Radio.Button key={mode} value={mode}>
							{PING_LABELS[mode]}
						</Radio.Button>)}
					</Radio.Group>
				</div>
				{!disabled && <Button size="small" className="cr-reset" icon={<UndoOutlined />}
					disabled={text === DEFAULT_TEMPLATE} onClick={editor.reset}
				>Reset template</Button>}
			</Flex>
			{preview.pingMode === "map-preview" && <Text type="secondary">
				Atlas adds a 64 × 64 map for the first ping. Without an authorized map or file permissions,
				Discord shows coordinates only.
			</Text>}
			{hint && <Text role="status" type="secondary">{hint}</Text>}
		</ExtendedPreview>
	</div>;
}
