import {ValidationError} from "@clusterio/lib";
import {MAX_MESSAGE_LENGTH, type DiscordBot} from "../discord/bot.js";
import type {NotificationCard, TestNotificationRequest, TestKind} from "../index.js";
import {isDiscordId, parseChannelSetting, sameServer} from "./channels.js";
import {MessageTemplate} from "./messages.js";
import {exampleMessage, sampleAchievement, type sampleRoute} from "./samples.js";

type SampleIcon = () => Promise<string | undefined>;

async function sampleCard(kind: TestKind, load?: SampleIcon): Promise<NotificationCard | undefined> {
	if (kind === "ACHIEVEMENT") {
		const icon = await load?.();
		return icon ? {...sampleAchievement, icon} : sampleAchievement;
	}
	if (kind === "RESEARCH") {
		const researchIcon = await load?.();
		if (researchIcon) { return {researchIcon}; }
	}
	return undefined;
}

export async function sendTestNotification(
	bot: Pick<DiscordBot, "checkChannel" | "send">, request: TestNotificationRequest, name: string,
	savedRoute: () => ReturnType<typeof sampleRoute>,
	sampleIcon?: SampleIcon, hostName?: string,
) {
	const {chat, maintenance, server, kind, template} = request;
	if (kind === "HOST" && request.instanceId !== null) {
		throw new ValidationError("Host tests use the Default row.");
	}
	const target = parseChannelSetting(maintenance ?? chat);
	if (target.kind !== "channel" || !isDiscordId(chat)
		|| target.id !== (maintenance ?? chat) || chat === maintenance) {
		throw new ValidationError("Choose a valid destination before testing.");
	}
	const format = MessageTemplate.parse(template, {hostName});
	if (format.problem) { throw new ValidationError(format.problem); }
	const verifyRoute = () => {
		const route = savedRoute();
		if (!route || route.chat !== chat || route.maintenance !== maintenance) {
			throw new ValidationError("The saved route is missing or has changed. Refresh Chat Relay and try again.");
		}
	};
	verifyRoute();
	for (const id of maintenance ? [chat, maintenance] : [chat]) {
		const check = await bot.checkChannel(id);
		if (check.verdict !== "ok" || !sameServer(check.place?.guildId, server)) {
			throw new ValidationError("Check the selected server and the bot’s channel permissions.");
		}
	}
	const preview = exampleMessage(kind, name, format, Math.floor(Date.now() / 1000));
	const line = `${preview} -test`;
	if (line.length > MAX_MESSAGE_LENGTH) {
		throw new ValidationError("The sample is too long. Shorten the template.");
	}
	const card = await sampleCard(kind, sampleIcon);
	// The route can change while waiting for Discord or the optional thumbnail.
	verifyRoute();
	const result = card ? await bot.send(target.id, line, card) : await bot.send(target.id, line);
	if (result.sent !== 1 || result.stopped) {
		throw new ValidationError("Discord did not confirm the test. Check the channel before retrying.");
	}
}
