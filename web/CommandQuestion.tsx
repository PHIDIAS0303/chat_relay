import {Modal, Typography} from "antd";
import type {DiscordCommand} from "../lib/discordCommands.js";
import {useGuilds} from "./CommandAccess.js";

export type Question = {name: string} & (
	| {kind: "discard" | "delete"}
	| {kind: "replace", draft: DiscordCommand, taken: string}
);

function details(question: Question, label: (guild: string) => string) {
	const {name} = question;
	switch (question.kind) {
		case "discard": return {
			title: "Discard unsaved changes?", accept: "Discard changes", cancel: "Keep editing",
			body: `Your changes to ${name ? `/${name}` : "the new command"} will be lost.`,
		};
		case "delete": return {
			title: `Delete /${name}?`, accept: "Delete",
			body: "It disappears from Discord, and its settings are gone. To pause it instead, turn it off.",
		};
		default: return {
			title: `Replace /${name}?`, accept: "Replace and save", cancel: "Go back",
			body: <div className="cr-command-form">
				<div>Another tool already uses this name for the bot on the Discord server{" "}
					<b>{label(question.draft.guild)}</b>.</div>
				<div><small>Existing command</small><div>{question.taken}</div></div>
				<div><small>Your command</small><div>{question.draft.description}</div></div>
				<Typography.Text type="warning">
					Nothing has been saved. Replacing the existing command removes it from Discord.
				</Typography.Text>
			</div>,
		};
	}
}

export function CommandQuestion({question}: {question?: Question & {answer(ok: boolean): void}}) {
	const guilds = useGuilds();
	const content = question && details(question, guilds.label);
	return <Modal open={Boolean(question)} title={content?.title} width={484}
		okText={content?.accept} cancelText={content?.cancel ?? "Cancel"} okButtonProps={{danger: true}}
		onOk={() => question?.answer(true)} onCancel={() => question?.answer(false)}>
		{content?.body}
	</Modal>;
}
