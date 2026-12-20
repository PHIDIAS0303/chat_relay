import {DesktopOutlined, InfoCircleOutlined, UndoOutlined} from "@ant-design/icons";
import {Button, Input, Space, Tooltip, Typography} from "antd";
import {DEFAULT_GAME_PREFIX} from "../index.js";
import {gameChatLine, MAX_PREFIX_LENGTH, validateGamePrefix} from "../lib/gameChat.js";

interface GamePrefixProps {
	ironPlateIcon?: string;
	value: string;
	onChange: (value: string) => void;
	disabled: boolean;
}

// Ant calls this only on overflow. Preserve the untouched end of a label when inserting
// in the middle, including closing brackets. Count Unicode code points like the validator.
function limitPrefixEdit(previous: string, next: string) {
	const {problem, effective} = validateGamePrefix(next);
	if (!problem) { return effective; }
	const before = Array.from(previous);
	const after = Array.from(next);
	let keep = 0;
	while (keep < MAX_PREFIX_LENGTH && before.at(-1 - keep) === after.at(-1 - keep)) { keep += 1; }
	after.splice(MAX_PREFIX_LENGTH - keep, after.length - MAX_PREFIX_LENGTH);
	return after.join("");
}

export function GamePrefixField({ironPlateIcon, value, onChange, disabled}: GamePrefixProps) {
	const {problem} = validateGamePrefix(value);
	return <div className="cr-game">
		<div className="cr-field">
			<h3>
				<DesktopOutlined /><label htmlFor="cr-game-prefix">In-game prefix</label>
				<Tooltip trigger={["hover", "focus", "click"]}
					title={`Labels Discord chat on all instances. ${MAX_PREFIX_LENGTH} characters max. Clear to hide.`}>
					<button type="button" className="cr-info" aria-label="About the in-game prefix">
						<InfoCircleOutlined />
					</button>
				</Tooltip>
			</h3>
			<Space.Compact>
				<Input id="cr-game-prefix" value={value} placeholder="No prefix" disabled={disabled}
					count={{
						max: MAX_PREFIX_LENGTH, strategy: text => Array.from(text).length,
						exceedFormatter: text => limitPrefixEdit(value, text),
					}}
					allowClear spellCheck={false} onChange={event => onChange(event.target.value)}
					status={problem ? "error" : undefined} aria-invalid={Boolean(problem)}
					aria-describedby={problem ? "cr-prefix-error" : undefined} />
				{!disabled && <Tooltip title={`Reset prefix to ${DEFAULT_GAME_PREFIX}`}>
					<Button aria-label="Reset in-game prefix" icon={<UndoOutlined />}
						disabled={value === DEFAULT_GAME_PREFIX} onClick={() => onChange(DEFAULT_GAME_PREFIX)} />
				</Tooltip>}
			</Space.Compact>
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
