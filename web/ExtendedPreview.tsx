import {useState} from "react";
import {RobotOutlined} from "@ant-design/icons";
import {Avatar, Button} from "antd";
import atlasExample from "./atlas-sample.jpg";
import {botAvatarUrl, type BotStatus} from "../index.js";
import {descriptor} from "../lib/events/catalog.js";
import {showsCoordinates} from "../lib/pings.js";
import {previewEvents, sampleAchievement} from "../lib/samples.js";
import type {TemplateKind} from "../lib/templates.js";
import {DiscordLine} from "./DiscordLine.js";
import {AdditionalPreviews, PreviewMessage, previewLine, type PreviewLine} from "./PreviewMessage.js";
import type {EditorItem} from "./TemplatePicker.js";
import {TestDialog, type PreviewProps} from "./TestDialog.js";

function Thumbnail({icon}: {icon: string}) {
	return <img src={`data:image/png;base64,${icon}`} width={54} height={54} alt="" />;
}

function AchievementPreview({icon, light}: {icon?: string, light?: boolean}) {
	return <div className="cr-achievement">
		<div>
			<strong>{light ? <mark>{sampleAchievement.title}</mark> : sampleAchievement.title}</strong>
			{sampleAchievement.description}
		</div>
		{icon && <Thumbnail icon={icon} />}
	</div>;
}

interface Preview extends PreviewProps {
	current: EditorItem;
	line: PreviewLine;
	template: string;
	invalid: boolean;
	bot: BotStatus | null;
}

export function ExtendedPreview(props: Preview) {
	const {images, events, current, bot, line} = props;
	const [compare, setCompare] = useState(false);
	function sample(kind: TemplateKind, message = previewLine(kind, props)) {
		const media = descriptor(kind).capabilities.presentation?.media;
		return <>
			<DiscordLine {...message} />
			{media === "map" && showsCoordinates(props.pingMode) && props.pingMaps && props.atlasShare
				&& <div className="cr-atlas-example"><img className="cr-map-preview" src={atlasExample}
					alt="Sample Atlas map centered on the first ping" /><small>Example with Atlas</small></div>}
			{media === "achievement" && images !== undefined
				&& <AchievementPreview icon={images?.achievementIcon} light={message.attachment} />}
			{media === "research" && images?.researchIcon && <div className="cr-research">
				<strong>{descriptor(kind).label}</strong>
				<img src={`data:image/png;base64,${images.researchIcon}`} alt="Mining productivity" />
			</div>}
		</>;
	}
	const shared = !current.id;
	return <section className="cr-panel cr-extended">
		<div className="cr-between">
			<h3>Discord preview</h3><span className="cr-muted">Sample data</span>
		</div>
		<div className="cr-preview cr-preview-card">
			<Avatar size={40} src={bot && botAvatarUrl(bot)} icon={<RobotOutlined />} alt="" />
			<div>
				<div className="cr-sender">{bot?.name || "Chat Relay"} <span>APP</span></div>
				<div className="cr-message" aria-live="polite">
					{current.plugin ? <DiscordLine {...line} /> : sample(current.kind ?? "JOIN", line)}
				</div>
				{current.kind && <AdditionalPreviews kind={current.kind} samples={props} />}
			</div>
		</div>
		<div className="cr-between">
			<Button type="link" className="cr-inline-link" aria-expanded={compare} onClick={() => setCompare(!compare)}>
				{compare ? "Hide all events" : "Preview all events"}
			</Button>
			{!current.plugin && <TestDialog {...props} event={current.kind ?? "JOIN"} shared={shared} />}
		</div>
		{compare && <div className="cr-preview">
			<table aria-label="Discord preview">
				<thead><tr><th scope="col">Event</th><th scope="col">Discord message</th></tr></thead>
				<tbody>{previewEvents.map(({value, label}) => <tr key={value}
					className={current.id === value ? "cr-current-event" : undefined}>
					<th scope="row">{label}</th>
					<td className="cr-message">{sample(value)}</td>
				</tr>)}
				{events.map(event => <tr key={event.key}>
					<th scope="row">{event.label}<div className="cr-muted">{event.owner}</div></th>
					<td className="cr-message"><PreviewMessage event={event} samples={props} /></td>
				</tr>)}</tbody>
			</table>
		</div>}
	</section>;
}
