import {useState} from "react";
import {ClockCircleOutlined} from "@ant-design/icons";
import {MessageTemplate} from "../lib/messages.js";
import {exampleMessage, previewEvents, sampleAchievement} from "../lib/samples.js";
import {DiscordLine} from "./DiscordLine.js";
import {TestDialog, type TestProps} from "./TestDialog.js";

function PreviewTable({template}: {template: string}) {
	const format = MessageTemplate.parse(template);
	const now = Math.floor(Date.now() / 1000);
	return <div className="cr-preview">
		<table aria-label="Discord preview">
			<thead><tr><th scope="col">Event</th><th scope="col">Discord message</th></tr></thead>
			<tbody>{previewEvents.map(({value, label}) => <tr key={value}>
				<th scope="row">{label}</th>
				<td className="cr-message">
					<DiscordLine text={exampleMessage(value, undefined, format, now)} />
					{value === "ACHIEVEMENT" && <div className="cr-achievement">
						<div>{sampleAchievement.title}</div>
						{sampleAchievement.description}
					</div>}
				</td>
			</tr>)}</tbody>
		</table>
	</div>;
}

export function ExtendedPreview(props: TestProps) {
	const [open, setOpen] = useState(false);
	return <details className="cr-extended" onToggle={event => setOpen(event.currentTarget.open)}>
		<summary><ClockCircleOutlined /> Extended preview</summary>
		{open && <>
			<TestDialog {...props} />
			<PreviewTable template={props.template} />
		</>}
	</details>;
}
