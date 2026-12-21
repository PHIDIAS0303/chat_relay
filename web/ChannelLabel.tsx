import {CommentOutlined, AudioOutlined, NotificationOutlined, SoundOutlined} from "@ant-design/icons";
import type {ChannelKind} from "../index.js";

const icons = {
	thread: {Icon: CommentOutlined, label: "Thread"},
	voice: {Icon: SoundOutlined, label: "Voice channel"},
	announcement: {Icon: NotificationOutlined, label: "Announcement channel"},
	stage: {Icon: AudioOutlined, label: "Stage channel"},
};

/** Older controllers and thread lookups omit the kind. Keep their original text label. */
export function channelLabel(name: string, kind?: ChannelKind) {
	if (!kind || kind === "text") { return `#${name}`; }
	const {Icon, label} = icons[kind];
	return <span><Icon title={label} aria-label={label} /> {name}</span>;
}
