import {useState} from "react";
import {InfoCircleOutlined} from "@ant-design/icons";
import {Button, Popover, Radio} from "antd";
import {clockText} from "../lib/messages.js";
import type {ClockMode} from "../lib/templateEditor.js";
import {timestampText} from "./DiscordLine.js";
import {TIMESTAMP_STYLES} from "../lib/markup.js";

interface TimestampGuideProps {
	disabled?: boolean;
	mode: ClockMode | null;
	change: (mode: ClockMode) => void;
	insert: (word: string) => void;
}

/** All styles use the same example time, in the reader's locale. */
function TimestampFormats({disabled, insert, mode}: Omit<TimestampGuideProps, "change">) {
	const seconds = Math.floor(Date.now() / 1000) - 300;
	const clock = mode === "utctime" ? "utctime" : "datetime";
	return <div className="cr-formats">
		<p>
			{mode === null && "Custom timestamps are preserved. Edit them directly or select one to replace it. "}
			Discord shows local time for each reader. UTC stays the same for everyone.
			{" "}R is relative. In Both mode it changes the Discord clock. Avoid backticks around Discord timestamps.
		</p>
		<table>
			<thead><tr>
				<th>Discord</th><th>UTC</th>
				<th>{clock === "datetime" ? "Local example" : "UTC example"}</th>
			</tr></thead>
			<tbody>
				{TIMESTAMP_STYLES.map(style => {
					const shown = clock === "datetime" || style === "R"
						? timestampText(seconds, style) : clockText(seconds, clock, style);
					return <tr key={style}>
						{["datetime", "utctime"].map(source => {
							const word = `{${source}:${style}}`;
							return <td key={source}><Button size="small" disabled={disabled}
								onClick={() => insert(word)}>{word}</Button></td>;
						})}
						<td>{shown}</td>
					</tr>;
				})}
			</tbody>
		</table>
	</div>;
}

export function TimestampGuide({disabled, insert, mode, change}: TimestampGuideProps) {
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const close = () => {
		setHovered(false);
		setFocused(false);
	};
	const formats = <TimestampFormats disabled={disabled} mode={mode} insert={word => {
		close();
		insert(word);
	}} />;
	return <div className="cr-clock">
		<div className="cr-clock-label"
			onFocus={() => setFocused(true)}
			onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) { setFocused(false); } }}
			onKeyDown={event => { if (event.key === "Escape") { close(); } }}>
			Time
			<Popover content={formats} placement="bottomLeft" trigger="hover" mouseLeaveDelay={0.25}
				open={hovered || focused} onOpenChange={setHovered}
				getPopupContainer={button => button.parentElement!}>
				<button type="button" className="cr-info" aria-label="Timestamp formats and examples"
					aria-expanded={hovered || focused} onClick={event => {
						event.currentTarget.focus();
						setFocused(true);
					}}><InfoCircleOutlined /></button>
			</Popover>
		</div>
		<Radio.Group aria-label="Timestamp format" size="small" value={mode}
			disabled={disabled || mode === null} onChange={event => change(event.target.value)}>
			<Radio.Button value="off">Off</Radio.Button>
			<Radio.Button value="datetime">Discord</Radio.Button>
			<Radio.Button value="utctime">UTC</Radio.Button>
			<Radio.Button value="both">Both</Radio.Button>
		</Radio.Group>
		{mode === null && <span>Custom</span>}
	</div>;
}
