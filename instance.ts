import type {InstancePluginContext} from "@clusterio/host";
import * as lib from "@clusterio/lib";
import {
	AchievementPreviewRequest, ChatEvent, ChatFromDiscordEvent, InviteNoticeEvent,
	FeatureListRequest, FeatureUpdatedEvent, FeatureRecord, sanitiseForFactorio
} from "./index.js";
import {inviteUrl, parseInviteSetting, type InviteCode} from "./lib/invites.js";
import {
	OutboundQueue, achievementLine, actionLine, autosaveLine, deathLine, type OutboundLine,
} from "./lib/outbound.js";
import {achievementLookup, previewIcon} from "./lib/achievements.js";
import {Type} from "@sinclair/typebox";
import {Check as check} from "@sinclair/typebox/value";
import { features, FeatureValue } from "./features.js";

const eventText = Type.String({minLength: 1, maxLength: 200});
const playerEvent = Type.Union([
	Type.Object({
		kind: Type.Literal("DEATH"), player: eventText,
		killer: Type.Optional(eventText), cause: Type.Optional(eventText),
	}),
	Type.Object({kind: Type.Literal("ACHIEVEMENT"), player: eventText, achievement: eventText}),
]);

interface ChatMessage extends OutboundLine {
	/** When the line was said, as `Date.prototype.toISOString` writes it. */
	datetime: string;
}

// How many lines wait for a controller that cannot be reached. Past that the oldest is dropped.
const QUEUE_LIMIT = 200;

/** Keep Clusterio 2.1.2's slot prediction confined to hosts without the completion hook. */
function attachAutosaveFinished(
	{instance, plugin, logger}: InstancePluginContext, finished: (name: string) => Promise<void>,
) {
	const hooks = instance.hooks as typeof instance.hooks & {autosaveFinished?: lib.AsyncHook<[string]>};
	if (hooks.autosaveFinished) {
		hooks.autosaveFinished.attach(plugin.name, finished);
		return;
	}

	instance.server.on("autosave-finished", name => {
		const slots = instance.config.get("factorio.player_online_autosave_slots");
		if (slots > 0 && (instance._hadPlayersOnline || instance.playersOnline.size)) {
			const slot = instance._playerAutosaveSlot;
			name = `_autosave_po${slot > slots ? 1 : slot}`;
		}
		finished(name).catch(err => logger.warn(`[Chat Relay] Autosave notice failed: ${err}`));
	});
}

/** The command that prints the invite to one player, and to nobody when they have left again. */
export function inviteNoticeCommand(playerName: string, code: InviteCode, serverName: string): string {
	const name = sanitiseForFactorio(serverName, 100);
	const line = `${name ? `${name} • ` : ""}Discord: ${inviteUrl(code)}`;
	return `/sc local player = game.get_player("${lib.escapeString(playerName)}") ` +
		`if player and player.connected then player.print("${lib.escapeString(line)}") end`;
}

/** Json as a lua expression for a table, inside a long bracket the json does not contain */
export function luaJson(value: unknown) {
	const json = JSON.stringify(value);
	let level = "=";
	while (json.includes(`]${level}]`)) {
		level += "=";
	}
	return `helpers.json_to_table[${level}[${json}]${level}]`;
}

export default async function(context: InstancePluginContext) {
	const {instance, host, plugin, logger} = context;

	/** Rcon is up and the lua side can take updates */
	let started = false;

	/** Enabled state of features which need it on this side, by name */
	const featureEnabled = new Map<string, boolean>();

	/** Subscribe, then send every feature */
	async function syncFeatures() {
		await instance.sendTo("controller", new lib.SubscriptionRequest(
			`chat_relay:${FeatureUpdatedEvent.name}`, "subscribe", Date.now(),
		));
		const records = await instance.sendTo("controller", new FeatureListRequest());
		await luaSendFeatures(records);
	}

	/** Every value of each feature is sent, so the lua side sets them all */
	async function luaSendFeatures(records: FeatureRecord[]) {
		if (!records.length) {
			return;
		}

		const updates = records.map(record => {
			featureEnabled.set(record.id, record.enabled);
			const values: Record<string, FeatureValue> = { enabled: record.enabled };
			for (const field of features.find(feature => feature.name === record.id)?.fields ?? []) {
				values[field.name] = field.name in record.values ? record.values[field.name] : field.default;
			}
			return { name: record.id, values };
		});
		await instance.sendRcon(`/sc chat_relay.features.receive_update(${luaJson(updates)})`, true);
	}

	const queue = new OutboundQueue<ChatMessage>(
		QUEUE_LIMIT,
		({datetime, message, kind, achievement}) => instance.sendTo(
			"controller", new ChatEvent(instance.name, datetime, message, kind, achievement),
		),
		() => host.connector.connected,
		{
			failed: err => logger.warn(`[Chat Relay] Failed to send chat to controller: ${err}`),
			full: limit => logger.warn(
				`[Chat Relay] ${limit} lines wait for the controller, which cannot be reached.` +
				" The oldest are dropped from here on.",
			),
			dropped: count => logger.warn(
				`[Chat Relay] ${count} lines were dropped while the controller could not be reached.`,
			),
		},
	);

	// Log-once guard: a busy channel plus a stopped instance or dead RCON would
	// otherwise write one error per message. Re-armed on controller connect.
	const warnedPrintFail = new Set<string>();

	const enqueue = (line: OutboundLine | null, datetime = new Date().toISOString()) => {
		if (line) { queue.push({...line, datetime}); }
		// Even an ignored action gives a previously failed send another chance.
		return queue.flush();
	};

	instance.hooks.start.attach(plugin.name, async () => {
		started = true;
		await syncFeatures();
	});

	instance.hooks.exit.attach(plugin.name, async () => {
		started = false;
	});

	instance.hooks.controllerConnectionEvent.attach(plugin.name, async (event) => {
		if (event === "connect" || event === "resume") {
			warnedPrintFail.clear();
			await queue.flush();
		}

		// A new session means the controller restarted and forgot the subscription
		if (event === "connect" && started) {
			await syncFeatures();
		}
	});

	instance.hooks.output.attach(plugin.name, async (output) => {
		if (output.type === "action") {
			await enqueue(actionLine(output.action, output.message, instance.playersOnline));
		}
	});

	attachAutosaveFinished(context, name => enqueue({kind: "AUTOSAVE", message: autosaveLine(name)}));

	const dataPath = (...parts: string[]) => instance.server.dataPath(...parts);
	const lookup = achievementLookup(dataPath);
	instance.handle(AchievementPreviewRequest, async () => ({icon: await previewIcon(dataPath)}));
	instance.server.handle<unknown>("chat_relay", async event => {
		if (!check(playerEvent, event)) { return; }
		const datetime = new Date().toISOString();
		const line = event.kind === "DEATH"
			? deathLine(event.player, event.cause, event.killer)
			: achievementLine(event.player, {id: event.achievement, ...await lookup(event.achievement)});
		await enqueue(line, datetime);
	});

	instance.handle(messages.FeatureUpdatedEvent, async event => {
		if (started) {
			await luaSendFeatures(event.updates.filter(feature => !feature.isDeleted));
		}
	});

	instance.handle(ChatFromDiscordEvent, async (event: ChatFromDiscordEvent) => {
		// Sanitised here, and nowhere before: any producer can publish this event, and this is
		// the process that actually calls game.print.
		const author = sanitiseForFactorio(event.author_name, 40);
		const message = sanitiseForFactorio(event.message);
		if (!message) { return; }

		const line = `[DC] ${author}: ${message}`;

		try {
			// game.print reaches every player and does NOT fire on_console_chat,
			// so this cannot echo back out through the outbound half.
			await instance.sendRcon(`/sc game.print("${lib.escapeString(line)}")`);
			logger.info(`[Chat Relay] ${line}`);
		} catch (err) {
			if (!warnedPrintFail.has(instance.name)) {
				warnedPrintFail.add(instance.name);
				logger.error(`[Chat Relay] Failed to print Discord message in game:\n${(err as Error).stack}`);
			}
		}
	});

	instance.handle(InviteNoticeEvent, async (event: InviteNoticeEvent) => {
		// Read again here: any producer can publish this event, and this is the process
		// that puts the text in a command.
		const setting = parseInviteSetting(event.invite);
		const player = sanitiseForFactorio(event.player_name, 60);
		if (setting.kind !== "invite" || !player) { return; }

		try {
			await instance.sendRcon(inviteNoticeCommand(player, setting.code, event.server_name || instance.name));
		} catch (err) {
			logger.warn(`[Chat Relay] Failed to print the Discord invite to ${player}: ${(err as Error).message}`);
		}
	});
}
