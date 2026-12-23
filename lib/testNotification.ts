import {encodeOverride} from "./templateMode.js";
import {ValidationError} from "@clusterio/lib";
import {MAX_MESSAGE_LENGTH, type DiscordBot} from "../discord/bot.js";
import type {NotificationCard, TestNotificationRequest, TestKind} from "../index.js";
import {isDiscordId, parseChannelSetting, sameServer} from "./channels.js";
import {MessageTemplate, validateTemplate, type InstanceDetails} from "./messages.js";
import {exampleMessage, sampleAchievement, sampleValues, type sampleRoute} from "./samples.js";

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

function testTargets({chat, maintenance, both}: TestNotificationRequest) {
	const target = parseChannelSetting(maintenance ?? chat);
	if (target.kind !== "channel" || (chat !== null && !isDiscordId(chat))
		|| target.id !== (maintenance ?? chat) || chat === maintenance) {
		throw new ValidationError("Choose a valid destination before testing.");
	}
	if (!both) { return [target.id]; }
	const first = parseChannelSetting(chat);
	if (first.kind !== "channel" || !maintenance) {
		throw new ValidationError("Both saved channels are required for this test.");
	}
	return [first.id, target.id];
}

export async function sendTestNotification(
	bot: Pick<DiscordBot, "checkChannel" | "send">, request: TestNotificationRequest, name: string,
	savedRoute: () => ReturnType<typeof sampleRoute>,
	sampleIcon?: SampleIcon, hostName?: string, instance?: InstanceDetails,
) {
	const {chat, maintenance, server, kind, template, custom} = request;
	if (kind === "HOST" && request.instanceId !== null) {
		throw new ValidationError("Host tests use the Default row.");
	}
	const targets = testTargets(request);
	const {problem} = validateTemplate(template, custom ? kind : undefined);
	if (problem) { throw new ValidationError(problem); }
	if (request.layout !== undefined && (!custom || !request.layout || validateTemplate(request.layout).problem)) {
		throw new ValidationError("Invalid shared layout for this test.");
	}
	const own = custom ? encodeOverride(template, request.layout !== undefined) : null;
	const format = MessageTemplate.forEvent(kind, request.layout ?? template, own, {
		hostName, instance, values: sampleValues(kind),
	});
	const verifyRoute = () => {
		const route = savedRoute();
		if (!route || route.chat !== chat || route.maintenance !== maintenance
			|| Boolean(route.both) !== Boolean(request.both) || (!chat && route.server !== server)) {
			throw new ValidationError("The saved route is missing or has changed. Refresh Chat Relay and try again.");
		}
	};
	verifyRoute();
	for (const id of maintenance ? [chat, maintenance] : [chat]) {
		if (!id) { continue; }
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
	for (const id of targets) {
		verifyRoute();
		const result = card ? await bot.send(id, line, card) : await bot.send(id, line);
		if (result.sent !== 1 || result.stopped) {
			throw new ValidationError("Discord did not confirm the test. Check the channel before retrying.");
		}
	}
}
