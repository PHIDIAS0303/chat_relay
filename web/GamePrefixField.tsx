import {useRef, useState} from "react";
import {DesktopOutlined, InfoCircleOutlined, UndoOutlined} from "@ant-design/icons";
import {Button, Input, type InputRef, Space, Tooltip, Typography} from "antd";
import {DEFAULT_GAME_PREFIX} from "../index.js";
import {gameChatLine, MAX_PREFIX_LENGTH, normalizePrefixStart, validateGamePrefix} from "../lib/gameChat.js";

interface GamePrefixProps {
	ironPlateIcon?: string;
	value: string;
	onChange: (value: string) => void;
	disabled: boolean;
}

const characters = (text: string) => Array.from(text).length;

// Trim only the overflow immediately before the caret. The DOM uses UTF-16 offsets,
// while the prefix limit counts code points. Ant restores the selection after formatting.
function limitPrefixEdit(input: HTMLInputElement | null | undefined, next: string, max: number) {
	const caret = input?.selectionStart ?? next.length;
	const prefix = next.slice(0, caret);
	const {problem, effective} = validateGamePrefix(next);
	if (!problem) {
		const position = Math.min(normalizePrefixStart(prefix).length, effective.length);
		input?.setSelectionRange(position, position);
		return effective;
	}
	const overflow = characters(next) - max;
	const left = Array.from(prefix).slice(0, -overflow).join("");
	input?.setSelectionRange(left.length, left.length);
	return left + next.slice(caret);
}

export function GamePrefixField({ironPlateIcon, value, onChange, disabled}: GamePrefixProps) {
	const {problem} = validateGamePrefix(value);
	const emptyHint = value ? undefined : "cr-prefix-empty";
	const input = useRef<InputRef>(null);
	// A legacy label may shrink one character at a time. Freeze this allowance during
	// IME composition so temporary input cannot raise the limit on commit.
	const [compositionLimit, setCompositionLimit] = useState<number>();
	const limit = compositionLimit ?? Math.max(MAX_PREFIX_LENGTH, characters(value));
	return <div className="cr-game">
		<div className="cr-field">
			<h3>
				<DesktopOutlined /><label htmlFor="cr-game-prefix">In-game prefix</label>
				<Tooltip trigger={["hover", "focus", "click"]}
					title={`Labels Discord chat on all instances. Use up to ${MAX_PREFIX_LENGTH} characters. ` +
						`Clear for no prefix. Reset restores ${DEFAULT_GAME_PREFIX}.`}>
					<button type="button" className="cr-info" aria-label="About the in-game prefix">
						<InfoCircleOutlined />
					</button>
				</Tooltip>
			</h3>
			<Space.Compact>
				<Input id="cr-game-prefix" ref={input} value={value} placeholder="No prefix" disabled={disabled}
					onCompositionStart={() => setCompositionLimit(limit)}
					onCompositionEnd={() => setCompositionLimit(undefined)}
					count={{
						max: limit, strategy: characters,
						exceedFormatter: text => limitPrefixEdit(input.current?.input, text, limit),
					}}
					allowClear spellCheck={false} onChange={event => onChange(event.target.value)}
					status={problem ? "error" : undefined} aria-invalid={Boolean(problem)}
					aria-describedby={problem ? "cr-prefix-error" : emptyHint} />
				{!disabled && <Tooltip title={`Reset prefix to ${DEFAULT_GAME_PREFIX}`}>
					<Button aria-label="Reset in-game prefix" icon={<UndoOutlined />}
						disabled={value === DEFAULT_GAME_PREFIX} onClick={() => onChange(DEFAULT_GAME_PREFIX)} />
				</Tooltip>}
			</Space.Compact>
			{!value && <span id="cr-prefix-empty" className="cr-muted">
				No prefix.{!disabled && ` Reset restores ${DEFAULT_GAME_PREFIX}.`}
			</span>}
		</div>
		<div className="cr-field">
			<label htmlFor="cr-game-line">Factorio preview</label>
			<output id="cr-game-line" htmlFor="cr-game-prefix" className="cr-game-line">
				{gameChatLine(value, "Ada", "Any spare")}{" "}
				<span className="cr-game-item">
					{ironPlateIcon && <img src={`data:image/png;base64,${ironPlateIcon}`} width={22} height={22}
						alt="" title=":iron_plate:" />}
					iron plates?
				</span>
			</output>
		</div>
		{problem && <Typography.Text id="cr-prefix-error" role="alert" type="danger">
			{problem} Preview uses {DEFAULT_GAME_PREFIX}.
		</Typography.Text>}
	</div>;
}
