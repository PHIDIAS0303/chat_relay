import {useContext, useEffect, useState, type PropsWithChildren} from "react";
import {ClockCircleOutlined} from "@ant-design/icons";
import {ControlContext, useInstances} from "@clusterio/web_ui";
import {AchievementPreviewRequest} from "../index.js";
import {MessageTemplate} from "../lib/messages.js";
import {exampleMessage, previewEvents, sampleAchievement} from "../lib/samples.js";
import {DiscordLine} from "./DiscordLine.js";
import {TestDialog, type TestProps} from "./TestDialog.js";

function InstalledThumbnail() {
	const control = useContext(ControlContext);
	const [icon, setIcon] = useState<string>();
	// A newly started game may be the first host with installed artwork.
	const [instances] = useInstances();
	const running = [...instances.values()].filter(i => i.status === "running")
		.map(i => i.id).sort((a, b) => a - b).join(",");
	useEffect(() => {
		let active = true;
		control.send(new AchievementPreviewRequest()).then(result => {
			if (active) { setIcon(result.icon); }
		}).catch(() => {
			// Older controllers can still show the text-only preview.
		});
		return () => { active = false; };
	}, [control, running]);
	return icon ? <img src={`data:image/png;base64,${icon}`} width={54} height={54} alt=""
		onError={() => setIcon(undefined)} /> : null;
}

function AchievementPreview({icon}: {icon?: string}) {
	return <div className="cr-achievement">
		<div><strong>{sampleAchievement.title}</strong>{sampleAchievement.description}</div>
		{icon ? <img src={`data:image/png;base64,${icon}`} width={54} height={54} alt="" /> : <InstalledThumbnail />}
	</div>;
}

type ExtendedProps = TestProps & {playerChat: string};

function PreviewTable({template, playerChat, pingMode, images, events}: ExtendedProps) {
	const format = MessageTemplate.parse(template, {hostName: "Example host", playerChat});
	const now = Math.floor(Date.now() / 1000);
	return <div className="cr-preview">
		<table aria-label="Discord preview">
			<thead><tr><th scope="col">Event</th><th scope="col">Discord message</th></tr></thead>
			<tbody>{previewEvents.map(({value, label}) => <tr key={value}>
				<th scope="row">{label}</th>
				<td className="cr-message">
					<DiscordLine text={exampleMessage(value, undefined, format, now, pingMode)} />
					{value === "ACHIEVEMENT" && images !== undefined
						&& <AchievementPreview icon={images?.achievementIcon} />}
					{value === "RESEARCH" && images?.researchIcon
						&& <div className="cr-research">
							<img src={`data:image/png;base64,${images.researchIcon}`} width={24} height={24} alt="" />
							{label}
						</div>}
				</td>
			</tr>)}
			{events.map(event => <tr key={event.key}>
				<th scope="row">{event.label}<div className="cr-muted">{event.owner}</div></th>
				<td className="cr-message"><DiscordLine text={format.render("Nauvis Hub", event.sample, now)} /></td>
			</tr>)}</tbody>
		</table>
	</div>;
}

export function ExtendedPreview({children, ...props}: PropsWithChildren<ExtendedProps>) {
	const [open, setOpen] = useState(false);
	return <details className="cr-extended" onToggle={event => setOpen(event.currentTarget.open)}>
		<summary><ClockCircleOutlined /> Extended preview</summary>
		{open && <>
			<TestDialog {...props} />
			{children}
			<PreviewTable {...props} />
		</>}
	</details>;
}
