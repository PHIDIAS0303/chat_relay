import type {ReactNode} from "react";
import {Tooltip} from "antd";
import {MinusOutlined} from "@ant-design/icons";

export type Pair = [boolean, boolean];

interface Side {
	label: ReactNode;
	name?: string;
	id?: string;
	hint?: ReactNode;
	empty?: boolean;
}

interface Props {
	name: string;
	left: Side;
	right?: Side;
	disabled: boolean;
	/** Chat buttons select sources. Notification buttons select destinations. */
	sources?: boolean;
	values: Pair[];
	onChange: (next: Pair) => void;
}

function pressed(values: boolean[]) {
	if (values.every(Boolean)) { return true; }
	return values.some(Boolean) ? "mixed" : false;
}

function selection(left: ReturnType<typeof pressed>, right: ReturnType<typeof pressed>) {
	if (left === "mixed" || right === "mixed") { return "mixed"; }
	if (left && right) { return "both"; }
	if (left) { return "left"; }
	return right ? "right" : "off";
}

export function DirectionButtons({name, left, right, disabled, sources, values, onChange}: Props) {
	const states = [pressed(values.map(pair => pair[0])), pressed(values.map(pair => pair[1]))] as const;
	const selected = selection(states[0], states[1]);
	const both = selected === "both";
	const mixed = selected === "mixed";
	const direction = selected === "left" ? "right" : "left";
	const flow = sources && (selected === "left" || selected === "right") ? direction : selected;

	function choose(target: "left" | "right" | "both") {
		if (selected === target) { return onChange([false, false]); }
		// Add the other side to a single selection. From both, keep just the clicked side.
		if (selected === "left" || selected === "right") { return onChange([true, true]); }
		onChange([target !== "right", target !== "left"]);
	}

	function side({label, name: title, id, hint, empty}: Side, index: 0 | 1) {
		const state = states[index];
		const button = <button type="button" id={id} aria-label={title} disabled={disabled}
			data-empty={empty || undefined} aria-pressed={state} onClick={() => choose(index ? "right" : "left")}>
			{state === "mixed" && <MinusOutlined />}<span className="cr-side-label">{label}</span>
		</button>;
		return hint ? <Tooltip title={hint} trigger={["hover", "focus"]}>{button}</Tooltip> : button;
	}

	return <div role="group" aria-label={name} className="cr-pair" data-selected={selected} data-flow={flow}>
		{side(left, 0)}
		{right && <button type="button" className="cr-center" disabled={disabled}
			aria-label="Toggle both" aria-pressed={both || (selected !== "off" && "mixed")}
			title={both ? "Turn both off" : "Turn both on"} onClick={() => choose("both")}>
			<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
				strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
				<path className="cr-right" d="M3 12h18m-4.5-4.5L21 12l-4.5 4.5" />
				<path className="cr-left" d="M21 12H3m4.5-4.5L3 12l4.5 4.5" />
				<path className="cr-off" d="M6 6l12 12M18 6L6 18" />
				{mixed && <path d="M5 12h14" />}
			</svg>
		</button>}
		{right && side(right, 1)}
	</div>;
}
