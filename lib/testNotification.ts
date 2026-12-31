import {encodeOverride} from "./templateMode.js";
import {descriptor} from "./events/catalog.js";
import {ValidationError} from "@clusterio/lib";
import {MAX_MESSAGE_LENGTH, refusalCodes, type DiscordBot, type SendOutcome} from "../discord/index.js";
import type {NotificationCard, TestNotificationRequest, TestKind} from "../index.js";
import {isDiscordId, parseChannelSetting, sameServer} from "./channels.js";
import {networkCode, reasonOf} from "./diagnostics.js";
import {MessageTemplate, validateTemplate, type InstanceDetails} from "./messages.js";
import {exampleMessage, sampleAchievement, sampleValues, type sampleRoute} from "./samples.js";

type SampleIcon = () => Promise<string | undefined>;

async function sampleCard(kind: TestKind, load?: SampleIcon): Promise<NotificationCard | undefined> {
	const media = descriptor(kind).capabilities.presentation?.media;
	if (media === "achievement") {
		const icon = await load?.();
		return icon ? {...sampleAchievement, icon} : sampleAchievement;
	}
	if (media === "research") {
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

/** The log gets the details. The admin is shown a reason only if it is one of our own texts. */
interface Failure {
	details: string;
	shown?: string | null;
}

function sendFailure({stopped}: SendOutcome): Failure {
	if (!stopped) { return {details: "nothing was sent"}; }
	if (stopped.kind === "refused") { return {details: stopped.reason, shown: stopped.reason}; }
	return {details: refusalCodes(stopped.error) || networkCode(stopped.error) || "send failed"};
}

export async function sendTestNotification(
	bot: Pick<DiscordBot, "checkChannel" | "send">, request: TestNotificationRequest, name: string,
	savedRoute: () => ReturnType<typeof sampleRoute>, warn: (text: string) => void,
	sampleIcon?: SampleIcon, hostName?: string, instance?: InstanceDetails,
) {
	const refuse = (id: string, text: string, {details, shown}: Failure): never => {
		warn(`[Chat Relay] Test notification to channel ${id} failed. Reason: ${reasonOf(details)}`);
		throw new ValidationError(shown ? `${text} Reason: ${shown}.` : text);
	};
	const {chat, maintenance, server, kind, template, custom} = request;
	if (descriptor(kind).sourceKind === "host" && request.instanceId !== null) {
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
		hostName, instance, values: sampleValues(kind, name), mode: "test",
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
		const unavailable = "the channel could not be checked";
		let check;
		try {
			check = await bot.checkChannel(id);
		} catch {
			return refuse(id, "Check the selected server and the bot’s channel permissions.", {details: unavailable});
		}
		if (check.verdict !== "ok" || !sameServer(check.place?.guildId, server)) {
			refuse(id, "Check the selected server and the bot’s channel permissions.", {
				details: check.verdict === "ok" ? "it is not on the selected server"
					: check.brief ?? unavailable,
				shown: check.brief,
			});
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
			refuse(id, "Discord did not confirm the test. Check the channel before retrying.",
				sendFailure(result));
		}
	}
}
