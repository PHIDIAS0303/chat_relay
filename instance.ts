import {randomUUID} from "node:crypto";
import type {Actor} from "./lib/chatMessages.js";
import type {InstancePluginContext} from "@clusterio/host";
import * as lib from "@clusterio/lib";
import {
	ActiveModPackEvent, ChatEvent, ChatFromDiscordEvent, InviteNoticeEvent, packLabel, sanitiseForFactorio,
} from "./index.js";
import {RunCommandRequest} from "./lib/commandMessages.js";
import {inviteUrl, parseInviteSetting, type InviteCode} from "./lib/invites.js";
import {gameChatLine} from "./lib/gameChat.js";
import {oneLine} from "./lib/oneLine.js";
import {printCommand, tellCommand} from "./lib/gameCommands.js";
import {
	OutboundQueue, achievementLine, actionActor, actionLine, autosaveFilename, autosaveLine, deathLine, presenceLine,
	researchLine,
	rocketLine, type OutboundLine,
} from "./lib/outbound.js";
import {achievementLookup} from "./lib/achievements.js";
import {Type} from "@sinclair/typebox";
import {Errors as errorsOf} from "@sinclair/typebox/errors";
import {Check as check} from "@sinclair/typebox/value";
import {OncePerKey} from "./lib/diagnostics.js";

const eventText = Type.String({minLength: 1, maxLength: 200});
const positiveCount = Type.Integer({minimum: 1});
const playerEvent = Type.Union([
	Type.Object({kind: Type.Literal("JOIN"), player: eventText, online: positiveCount}),
	Type.Object({
		kind: Type.Literal("LEAVE"), player: eventText, online: Type.Integer({minimum: 0}), reason: eventText,
		reasonCode: Type.Optional(Type.String({maxLength: 64})),
	}),
	Type.Object({kind: Type.Literal("ROCKET"), count: positiveCount}),
	Type.Object({
		kind: Type.Literal("RESEARCH"), technology: eventText, level: Type.Optional(Type.Integer({minimum: 0})),
	}),
	Type.Object({
		kind: Type.Literal("DEATH"), player: eventText,
		killer: Type.Optional(eventText), cause: Type.Optional(eventText),
	}),
	Type.Object({kind: Type.Literal("ACHIEVEMENT"), player: eventText, achievement: eventText}),
]);

/** The kind of an event that does not match, and which part of it is wrong. Its values are not repeated. */
function invalidEvent(event: unknown) {
	const schema = playerEvent.anyOf.find(({properties: {kind}}) => (
		typeof event === "object" && event !== null && "kind" in event && event.kind === kind.const
	));
	const [error] = schema ? errorsOf(schema, event) : [];
	return {kind: schema?.properties.kind.const, reason: error ? `${error.path}, ${error.message}` : "unknown kind"};
}

interface ChatMessage extends OutboundLine {
	actor?: Actor;
	atlasWorld?: string;
	/** When the line was said, as `Date.prototype.toISOString` writes it. */
	datetime: string;
}

// How many lines wait for a controller that cannot be reached. Past that the oldest is dropped.
const QUEUE_LIMIT = 200;

/** Without a valid Atlas world ID the controller can still relay the coordinates. */
function readAtlasWorld(instance: InstancePluginContext["instance"]): string | undefined {
	try {
		const world: unknown = Reflect.get(instance, Symbol.for("clusterio_atlas.worldId"));
		return typeof world === "string" && world.length <= 36 ? world : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Keep Clusterio 2.1.2's slot prediction confined to hosts without the completion hook.
 * See docs/compatibility.md for when it can go.
 */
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

/** The command that prints the invite to one player. */
export function inviteNoticeCommand(
	playerName: string, code: InviteCode, serverName: string, patched: boolean,
): string {
	const name = sanitiseForFactorio(serverName, 100);
	return tellCommand(playerName, `${name ? `${name} • ` : ""}Discord: ${inviteUrl(code)}`, patched);
}

export default async function(context: InstancePluginContext) {
	const {instance, host, plugin, logger} = context;
	// Save patching only changes on restart, even if the controller updates the setting mid-game.
	const patched = instance.config.get("factorio.enable_save_patching");
	// Lines that waited out a broken connection say nothing about when a player moved. Lines of one
	// burst wait for each other too, but only for a moment.
	let stalled = false;
	const queue = new OutboundQueue<ChatMessage>(
		QUEUE_LIMIT,
		async line => {
			const {datetime, message, kind, achievement, technology, atlasWorld, values} = line;
			const actor = line.actor && {...line.actor, delayed: line.actor.delayed || stalled};
			try {
				await instance.sendTo("controller", new ChatEvent(
					instance.name, datetime, message, kind, achievement, technology, atlasWorld, values, actor,
				));
			} catch (err) {
				stalled = true;
				// Another flush can end before this line is back in the queue.
				line.actor = actor && {...actor, delayed: true};
				throw err;
			}
		},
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
	// otherwise write one error per message. Re-armed by a printed line and on controller connect.
	const warnedPrintFail = new Set<string>();

	const flush = async () => {
		await queue.flush();
		stalled = queue.length > 0 && (stalled || !host.connector.connected);
	};
	const enqueue = (
		line: OutboundLine | null, name?: string, reasonCode?: string, datetime = new Date().toISOString(),
	) => {
		if (line) {
			// Snapshot the Atlas plugin's verified save identity before this line can be queued.
			const atlasWorld = line.kind === "CHAT" && line.message.includes("\\[gps=")
				? readAtlasWorld(instance) : undefined;
			const actor = name && name.length <= 200 ? {
				id: randomUUID(), name, reasonCode,
				delayed: !host.connector.connected || instance.status !== "running",
			} : undefined;
			queue.push({...line, datetime, atlasWorld, actor});
		}
		// Even an ignored action gives a previously failed send another chance.
		return flush();
	};

	// Clusterio invokes start after loading the pack and before announcing the running status.
	let loadedPack: string | undefined;
	const reportPack = () => {
		if (!loadedPack || !host.connector.connected) { return; }
		try {
			instance.sendTo("controller", new ActiveModPackEvent(loadedPack));
		} catch {
			logger.verbose("[Chat Relay] Active pack unavailable to the controller. Using configured pack.");
		}
	};
	instance.hooks.start.attach(plugin.name, async () => {
		loadedPack = packLabel(instance.activeModPack?.name);
		reportPack();
	});
	instance.hooks.controllerConnectionEvent.attach(plugin.name, async (event) => {
		if (event === "connect" || event === "resume") {
			if (instance.status === "running") { reportPack(); }
			warnedPrintFail.clear();
			await flush();
		}
	});

	instance.hooks.output.attach(plugin.name, async (output) => {
		if (output.type === "action") {
			// Patched saves supply the roster and disconnect reason. Kicks retain the log's reason.
			if (patched && (output.action === "JOIN" || output.action === "LEAVE")) { return; }
			await enqueue(actionLine(output.action, output.message, instance.playersOnline),
				actionActor(output.action, output.message));
		}
	});

	attachAutosaveFinished(context, name => enqueue({
		kind: "AUTOSAVE", message: autosaveLine(name), values: {filename: autosaveFilename(name)},
	}));

	const dataPath = (...parts: string[]) => instance.server.dataPath(...parts);
	const lookup = achievementLookup(dataPath);
	const warnedInvalid = new OncePerKey<string | undefined>();
	instance.server.handle<unknown>("chat_relay", async event => {
		if (!check(playerEvent, event)) {
			const {kind, reason} = invalidEvent(event);
			warnedInvalid.once(kind, () => logger.warn(
				`[Chat Relay] Ignored an invalid ${kind ? `${kind} ` : ""}event from the save. Reason: ${reason}`,
			));
			return;
		}
		// Keep the original actor and prototype IDs for matching. Only display text is cleaned.
		switch (event.kind) {
			case "JOIN": return enqueue(
				presenceLine(event.kind, oneLine(event.player), "joined the game", event.online), event.player,
			);
			case "LEAVE": return enqueue(
				presenceLine(event.kind, oneLine(event.player), oneLine(event.reason), event.online),
				event.player, event.reasonCode,
			);
			case "ROCKET": return enqueue(rocketLine(event.count));
			case "RESEARCH": return enqueue(researchLine(event.technology, event.level));
			case "DEATH": return enqueue(
				deathLine(oneLine(event.player), event.cause && oneLine(event.cause),
					event.killer && oneLine(event.killer)), event.player,
			);
			case "ACHIEVEMENT": {
				const datetime = new Date().toISOString();
				const details = await lookup(event.achievement);
				const line = achievementLine(oneLine(event.player), {id: event.achievement, ...details});
				return enqueue(line, event.player, undefined, datetime);
			}
			default: return event satisfies never;
		}
	});

	// Clusterio can include the full command in an RCON error, including chat or an invite.
	const printFailure = () => {
		if (!patched && !instance.config.get("factorio.enable_script_commands")) {
			return "Save patching and script commands are both disabled.";
		}
		return "The RCON command failed.";
	};

	instance.handle(ChatFromDiscordEvent, async (event: ChatFromDiscordEvent) => {
		const line = gameChatLine(event.prefix, event.author_name, event.message);
		if (!line) { return; }

		try {
			// game.print reaches every player and does NOT fire on_console_chat,
			// so this cannot echo back out through the outbound half.
			// Both the save command and /sc are silent on success. Have Clusterio reject any reply.
			await instance.sendRcon(printCommand(line, patched), true);
			logger.verbose("[Chat Relay] Sent a Discord message to Factorio.");
		} catch {
			if (!warnedPrintFail.has(instance.name)) {
				warnedPrintFail.add(instance.name);
				logger.error(`[Chat Relay] Failed to print Discord message in game. ${printFailure()}`);
			}
			return;
		}
		warnedPrintFail.delete(instance.name);
	});

	// The controller has checked the person and the command. An error goes back to it.
	instance.handle(RunCommandRequest, ({line}: RunCommandRequest) => instance.sendRcon(line, false, plugin.name));

	instance.handle(InviteNoticeEvent, async (event: InviteNoticeEvent) => {
		// Read again here: any producer can publish this event, and this is the process
		// that puts the text in a command.
		const setting = parseInviteSetting(event.invite);
		const player = sanitiseForFactorio(event.player_name, 60);
		if (setting.kind !== "invite" || !player) { return; }

		try {
			const command = inviteNoticeCommand(player, setting.code, event.server_name || instance.name, patched);
			await instance.sendRcon(command, true);
		} catch {
			logger.warn(`[Chat Relay] Failed to print the Discord invite. ${printFailure()}`);
		}
	});
}
