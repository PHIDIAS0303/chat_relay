import {UndoOutlined} from "@ant-design/icons";
import {Button, Flex, Input, Radio, Typography} from "antd";
import {DEFAULT_TEMPLATE, MAX_TEMPLATE_LENGTH} from "../index.js";
import {PING_LABELS, PING_MODES, type PingMode} from "../lib/pings.js";
import {CHAT_FIELDS, FIELDS} from "../lib/templateEditor.js";
import {ExtendedPreview} from "./ExtendedPreview.js";
import type {PreviewProps} from "./TestDialog.js";
import {TimestampGuide} from "./TimestampGuide.js";
import {useTemplateEditor} from "./useTemplateEditor.js";

const {Text} = Typography;

export interface TemplateFieldProps {
	/** The id of the text field, for its label. */
	id?: string;
	value: string;
	playerChat: string | null;
	onPlayerChatChange: (value: string) => void;
	onChange: (value: string) => void;
	disabled?: boolean;
	preview: PreviewProps;
	onPingChange: (mode: PingMode) => void;
}

/** Preview chat and notifications as the template changes. */
export function TemplateField({
	id, value, onChange, disabled, preview, onPingChange, playerChat, onPlayerChatChange,
}: TemplateFieldProps) {
	const editor = useTemplateEditor(value, onChange);
	const chat = useTemplateEditor(playerChat ?? "", onPlayerChatChange, true);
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
		{chat.problem && <Text type="danger" role="alert">
			Player chat template in Extended preview is invalid. {chat.problem}
		</Text>}
		<ExtendedPreview {...preview} template={editor.effective} playerChat={chat.text} invalid={Boolean(problem)}>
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
			<Flex vertical gap="small" className="cr-player-template">
				<Flex align="center" wrap gap={6}>
					<label htmlFor="cr-player-chat">Player chat template</label>
					{CHAT_FIELDS.map(word => <Button size="small" key={word} disabled={disabled}
						aria-label={`Insert ${word} in player chat`} onClick={() => chat.insert(word)}
					>{word}</Button>)}
					{!disabled && <Button size="small" className="cr-reset" disabled={!chat.text}
						onClick={() => onPlayerChatChange("")}>Use message template</Button>}
				</Flex>
				<Input.TextArea rows={2} spellCheck={false} ref={chat.input} id="cr-player-chat"
					value={chat.text} placeholder={`Uses ${editor.effective}`}
					maxLength={MAX_TEMPLATE_LENGTH} disabled={disabled} aria-invalid={Boolean(chat.problem)}
					status={chat.problem ? "error" : undefined} onFocus={chat.clearHint}
					onChange={event => chat.typeText(event.target.value)} />
				<Text type="secondary">
					Applies to chat and /shout. Add {"{user}"} to separate the sender from {"{content}"}.
				</Text>
				{chat.repeated.length > 0 && <Text type="warning">
					Repeated placeholders in player chat will repeat their values. Check {chat.repeated.join(", ")}.
				</Text>}
				{chat.unknown.length > 0 && <Text type="warning">
					Unknown placeholders appear as typed: {chat.unknown.join(", ")}
				</Text>}
				{chat.hint && <Text role="status" type="secondary">{chat.hint}</Text>}
			</Flex>
		</ExtendedPreview>
	</div>;
}
