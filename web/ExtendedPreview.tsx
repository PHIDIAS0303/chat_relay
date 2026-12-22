import {useContext, useEffect, useState, type PropsWithChildren} from "react";
import {ClockCircleOutlined} from "@ant-design/icons";
import {ControlContext, useInstances} from "@clusterio/web_ui";
import {AchievementPreviewRequest} from "../index.js";
import {MessageTemplate, noticeTemplate} from "../lib/messages.js";
import {exampleMessage, previewEvents, sampleAchievement, sampleInstance} from "../lib/samples.js";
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

function PreviewTable({template, templates, pingMode, images, events, event: current}: TestProps) {
	const options = {hostName: "Example host", instance: sampleInstance};
	const format = MessageTemplate.parse(template, {...options, playerChat: templates.CHAT});
	const now = Math.floor(Date.now() / 1000);
	// Keep the selected sample visible just below its editor, including on a narrow screen.
	const rows = [...previewEvents].sort((a, b) => Number(b.value === current) - Number(a.value === current));
	const sample = (kind: typeof previewEvents[number]["value"]) => {
		const selected = kind === "CHAT" ? format : MessageTemplate.parse(
			noticeTemplate(template, templates[kind]), options,
		);
		return exampleMessage(kind, undefined, selected, now, pingMode);
	};
	return <div className="cr-preview">
		<table aria-label="Discord preview">
			<thead><tr><th scope="col">Event</th><th scope="col">Discord message</th></tr></thead>
			<tbody>{rows.map(({value, label}) => <tr key={value}
				className={current !== "CHAT" && current === value ? "cr-current-event" : undefined}>
				<th scope="row">{label}</th>
				<td className="cr-message">
					<DiscordLine text={sample(value)} />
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

export function ExtendedPreview({children, ...props}: PropsWithChildren<TestProps>) {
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
