import {Tooltip} from "antd";

type Pair = [fromFactorio: boolean, fromDiscord: boolean];

interface Side {
	label: string;
	id: string;
	hint: string;
}

interface Props {
	name: string;
	left: Side;
	right: Side;
	disabled: boolean;
	value: Pair;
	onChange: (next: Pair) => void;
}

function direction([game, discord]: Pair) {
	if (game) { return discord ? "both" : "right"; }
	return discord ? "left" : "off";
}

export function DirectionButtons({name, left, right, disabled, value, onChange}: Props) {
	const flow = direction(value);
	const both = flow === "both";

	function choose(index: 0 | 1) {
		// From two-way chat, keep just the selected source. Otherwise toggle it.
		if (both) { return onChange([index === 0, index === 1]); }
		const next: Pair = [...value];
		next[index] = !next[index];
		onChange(next);
	}

	function side({label, id, hint}: Side, index: 0 | 1) {
		return <Tooltip title={hint} trigger={["hover", "focus"]}>
			<button type="button" id={id} disabled={disabled} aria-pressed={value[index]}
				onClick={() => choose(index)}>
				{label}
			</button>
		</Tooltip>;
	}

	return <div role="group" aria-label={name} className="cr-pair" data-flow={flow}>
		{side(left, 0)}
		<button type="button" className="cr-center" disabled={disabled}
			aria-label="Toggle both" aria-pressed={both || (flow !== "off" && "mixed")}
			title={both ? "Turn both off" : "Turn both on"} onClick={() => onChange([!both, !both])}>
			<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
				strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
				<path className="cr-right" d="M3 12h18m-4.5-4.5L21 12l-4.5 4.5" />
				<path className="cr-left" d="M21 12H3m4.5-4.5L3 12l4.5 4.5" />
				<path className="cr-off" d="M6 6l12 12M18 6L6 18" />
			</svg>
		</button>
		{side(right, 1)}
	</div>;
}
