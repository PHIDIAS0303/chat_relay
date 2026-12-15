import {useContext, useEffect, useState} from "react";
import {ClockCircleOutlined} from "@ant-design/icons";
import {ControlContext} from "@clusterio/web_ui";
import {AchievementPreviewRequest} from "../index.js";
import {MessageTemplate} from "../lib/messages.js";
import {exampleMessage, previewEvents, sampleAchievement} from "../lib/samples.js";
import {DiscordLine} from "./DiscordLine.js";
import {TestDialog, type TestProps} from "./TestDialog.js";

function AchievementPreview() {
	const control = useContext(ControlContext);
	const [icon, setIcon] = useState<string>();
	useEffect(() => {
		let active = true;
		control.send(new AchievementPreviewRequest()).then(result => {
			if (active) { setIcon(result.icon); }
		}).catch(() => {
			// Older controllers can still show the text-only preview.
		});
		return () => { active = false; };
	}, [control]);
	return <div className="cr-achievement">
		<div><strong>{sampleAchievement.title}</strong>{sampleAchievement.description}</div>
		{icon && <img src={`data:image/png;base64,${icon}`} width={54} height={54} alt=""
			onError={() => setIcon(undefined)} />}
	</div>;
}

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
					{value === "ACHIEVEMENT" && <AchievementPreview />}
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
