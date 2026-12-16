import type {ControllerPluginContext, InstanceRecord} from "@clusterio/controller";
import * as lib from "@clusterio/lib";
import * as path from "node:path";
import {ValidationError} from "@clusterio/lib";
import {DiscordBot} from "./discord/index.js";
import type {InstanceView} from "./lib/channels.js";
import {
	AchievementPreviewRequest, BotStatusRequest, ChannelCheckResult, ChannelListResult,
	ChatEvent, ChatFromDiscordEvent, CheckChannelRequest, CheckInviteRequest,
	FeatureRecord, FeatureUpdatedEvent, FeatureListRequest, FeatureUpdateRequest,
	InviteCheckResult, InviteNoticeEvent, ListChannelsRequest, ListServersRequest,
  mapNotices, ServerListResult, TestNotificationRequest,
} from "./index.js";
import {previewIconLookup} from "./lib/achievements.js";
import {exportedIconLookup} from "./lib/exportedIcons.js";
import {previewPack, SAMPLE_ACHIEVEMENT_ID} from "./lib/iconPack.js";
import {inviteOf, inviteServerName, inviteUrl} from "./lib/invites.js";
import {secondsOf} from "./lib/messages.js";
import {
	auditChange, DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, INSTANCE_CHANNEL, INSTANCE_MAINTENANCE,
	INVITE, NOTICE_FIELDS, SEPARATE_MAINTENANCE, TEMPLATE, TOKEN,
} from "./lib/settings.js";
import {TokenBuckets} from "./lib/buckets.js";
import {sampleRoute} from "./lib/samples.js";
import {sendTestNotification} from "./lib/testNotification.js";
import {Relay} from "./relay.js";
import { features, pruneFeatureValues, validateFeatureValues } from "./features.js";

// Controller-side half of the chat relay: it hands the cluster to the relay (relay.ts), tells it
// what happens there, and answers what the dashboard asks.
//

// The controller settings that are only checked, with nothing to reconnect, when one changes.
const SETTINGS_CHECKED: ReadonlySet<string> = new Set([
	TEMPLATE, INVITE,
]);

export default async function(context: ControllerPluginContext) {
	const {controller, logger, plugin} = context;
	const databaseDirectory = controller.config.get("controller.database_directory");

	const featureStore = await lib.SubscribableDatastore.fromProvider(new lib.JsonIdDatastoreProvider(
		path.join(databaseDirectory, "chat_relay", "features.json"),
		FeatureRecord.fromJSON.bind(FeatureRecord),
	));

	const viewOf = (instance: Readonly<InstanceRecord>): InstanceView => ({
		id: instance.id,
		name: instance.config.get("instance.name"),
		running: instance.status === "running",
		channel: instance.config.get(INSTANCE_CHANNEL),
		maintenance: instance.config.get(INSTANCE_MAINTENANCE),
	});

	// The connection to Discord. A line that is written there arrives at the relay.
	const bot = new DiscordBot(logger, message => relay.receive(message), () => relay.gatewayLost());

	const relay = new Relay(bot, {
		config: () => ({
			token: controller.config.get(TOKEN) ?? undefined,
			defaultChannel: controller.config.get(DEFAULT_CHANNEL),
			maintenance: controller.config.get(SEPARATE_MAINTENANCE) ? {
				defaultChannel: controller.config.get(DEFAULT_MAINTENANCE),
				selected: mapNotices(item => controller.config.get(item.maintenanceField)),
			} : null,
			template: controller.config.get(TEMPLATE),
			invite: controller.config.get(INVITE),
			notices: mapNotices(item => controller.config.get(item.field)),
		}),
		instances: () => {
			const instances: InstanceView[] = [];
			for (const instance of controller.instances.values()) {
				// A template is never started, so it has no chat and needs no channel of its own.
				if (instance.status === "deleted" || instance.config.get("instance.is_template")) { continue; }
				instances.push(viewOf(instance));
			}
			return instances;
		},
		print: async (instanceId, authorName, message) => {
			await controller.sendTo({instanceId}, new ChatFromDiscordEvent(authorName, message));
		},
	}, logger);

	/** Add new features, delete removed ones, and drop stored values which no longer fit a field */
	function reconcileFeatures() {
		const declared = new Map(features.map(feature => [feature.name, feature]));
		for (const record of featureStore.values()) {
			const feature = declared.get(record.id);
			if (!feature) {
				logger.warn(`Dropping stored config of removed feature ${record.id}`);
				featureStore.delete(record);
				continue;
			}

			const { kept, dropped } = pruneFeatureValues(feature, record.values);
			if (dropped.length) {
				logger.warn(`Dropping stored values of ${record.id} which no longer match a setting: ${dropped.join(", ")}`);
				featureStore.set(new FeatureRecord(record.id, record.enabled, kept));
			}
		}

		const missing = features.filter(feature => !featureStore.has(feature.name));
		if (missing.length) {
			featureStore.setMany(missing.map(feature => new FeatureRecord(feature.name, true)));
		}
	}

	reconcileFeatures();

	controller.subscriptions.handle(FeatureUpdatedEvent, async request => {
		const updates = [...featureStore.values()].filter(feature => feature.updatedAtMs > request.lastRequestTimeMs);
		return updates.length ? new FeatureUpdatedEvent(updates) : null;
	});

	featureStore.on("update", updates => {
		controller.subscriptions.broadcast(new FeatureUpdatedEvent(updates));
	});

	controller.handle(FeatureListRequest, async () => [...featureStore.values()]);

	controller.handle(FeatureUpdateRequest, async (request: FeatureUpdateRequest) => {
		let values;
		try {
			values = validateFeatureValues(request.id, request.values);
		} catch (err: any) {
			throw new lib.ValidationError(err.message);
		}

		const feature = new FeatureRecord(request.id, request.enabled, values);
		featureStore.set(feature);
		return feature;
	});

	controller.hooks.save.attach(plugin.name, async () => {
		await featureStore.save();
	});

	const exportedIcon = exportedIconLookup();
	const defaultPackId = () => controller.config.get("controller.default_mod_pack_id");
	const packById = (id: number | null) => (id === null ? undefined : controller.modPacks.get(id));

	controller.handle(ChatEvent, async (request: ChatEvent, src: lib.Address) => {
		// The address the event arrived from says which instance sent it. The name in
		// the payload is only what that instance called itself when it queued the line.
		const instance = controller.instances.get(src.id);
		if (!instance) { return; }

		// A line is stamped by the instance when it is said, and may arrive later. A stamp that
		// names no moment is from an instance on an older version: the line is given the time now.
		const seconds = secondsOf(request.datetime) ?? Math.floor(Date.now() / 1000);
		let card = request.achievement;
		if (request.kind === "ACHIEVEMENT" && card?.id) {
			// An instance's modded achievement may differ from a namesake in another pack.
			const pack = packById(instance.config.get("factorio.mod_pack_id") ?? defaultPackId());
			const icon = await exportedIcon(pack, card.id);
			if (icon) { card = {...card, icon}; }
		}
		await relay.chat(viewOf(instance), seconds, request.message, request.kind, card);
	});

	// The top of the plugin's page: whether the token that is stored works.
	controller.handle(BotStatusRequest, async () => relay.botStatus());

	const installedIcon = previewIconLookup(() => {
		// Instances on the same host share one client installation.
		const hosts = new Map<number, number>();
		for (const instance of controller.instances.values()) {
			if (instance.status !== "running") { continue; }
			const host = instance.config.get("instance.assigned_host");
			if (host !== null) { hosts.set(host, instance.id); }
		}
		return hosts.values();
	}, async instanceId => (await controller.sendTo({instanceId}, new AchievementPreviewRequest())) ?? {});
	const sampleIcon = async () => {
		const pack = previewPack(packById(defaultPackId()), controller.modPacks.values());
		return await exportedIcon(pack, SAMPLE_ACHIEVEMENT_ID) ?? installedIcon();
	};
	controller.handle(AchievementPreviewRequest, async () => ({icon: await sampleIcon()}));

	const tests = new TokenBuckets(4, 0.5, () => {});
	controller.handle(TestNotificationRequest, async (request: TestNotificationRequest, src: lib.Address) => {
		if (!tests.take(String(src.id))) { throw new ValidationError("Wait a few seconds before testing again."); }
		const instance = () => {
			if (request.instanceId === null) { return undefined; }
			const record = controller.instances.get(request.instanceId);
			if (!record || record.status === "deleted" || record.config.get("instance.is_template")) {
				throw new ValidationError("Choose an available instance.");
			}
			return viewOf(record);
		};
		const route = () => sampleRoute(request.kind, field => controller.config.get(field), instance());
		await sendTestNotification(bot, request, instance()?.name ?? "Nauvis Hub", route, sampleIcon);
		logger.info(`[Chat Relay] Sent ${request.kind} test to channel ${request.maintenance ?? request.chat}`);
	});

	// The dashboard's channel fields: the server and channel of what is typed there.
	controller.handle(CheckChannelRequest, async (request: CheckChannelRequest) => {
		const check = await bot.checkChannel(request.channel);
		return new ChannelCheckResult(check.verdict, check.brief, check.label, [...check.problems], check.place);
	});

	// The dashboard's server dropdowns: the servers the bot is in.
	controller.handle(ListServersRequest, async () => {
		const servers = await bot.listServers();
		return new ServerListResult(servers !== null, servers ?? []);
	});

	// The dashboard's channel dropdowns: the channels of one server that the bot can use.
	controller.handle(ListChannelsRequest, async (request: ListChannelsRequest) => {
		const channels = await bot.listChannels(request.server);
		return new ChannelListResult(channels !== null, channels ?? []);
	});

	// The dashboard's invite fields: where the link that is typed there leads.
	controller.handle(CheckInviteRequest, async (request: CheckInviteRequest) => {
		const check = await bot.checkInvite(request.invite);
		return new InviteCheckResult(
			check.verdict, check.brief, [...check.problems], check.place, check.members, check.online,
			check.expiresAt,
		);
	});

	const serverName = inviteServerName(async code => (await bot.checkInvite(code)).place?.guildName);

	// A player who joins is told where the Discord server is, by the instance they joined. The
	// invite is one for the cluster: set, every instance prints it.
	controller.hooks.playerEvent.attach(plugin.name, async (instance, event) => {
		if (event.type !== "join") { return; }

		const currentInvite = () => inviteOf(controller.config.get(INVITE));
		const code = currentInvite();
		if (!code) { return; }

		try {
			const name = await serverName(code);
			if (currentInvite() !== code) { return; }
			const notice = new InviteNoticeEvent(event.name, inviteUrl(code), name);
			await controller.sendTo({instanceId: instance.id}, notice);
		} catch (err) {
			logger.warn(`[Chat Relay] The invite could not be sent to ${event.name}: ${(err as Error).message}`);
		}
	});

	const audit = (owner: string, field: string, curr: unknown, prev: unknown) => {
		const change = auditChange(owner, field, curr, prev);
		if (change) { logger.info(`[Chat Relay] Settings changed ${change}`); }
	};
	controller.config.on("fieldChanged", (field, curr, prev) => {
		audit("Controller", field, curr, prev);
		if (field === TOKEN) {
			relay.tokenChanged();
		} else if (field === DEFAULT_CHANNEL
			|| field === DEFAULT_MAINTENANCE
			|| field === SEPARATE_MAINTENANCE) {
			relay.channelsChanged();
		} else if (NOTICE_FIELDS.includes(field)) {
			relay.noticesChanged();
		} else if (SETTINGS_CHECKED.has(field)) {
			relay.settingsChanged();
		}
	});

	controller.hooks.instanceConfigFieldChanged.attach(plugin.name, async (instance, field, curr, prev) => {
		audit(`${instance.config.get("instance.name")} (${instance.id})`, field, curr, prev);
		// The name is in the check lines, so a rename is a change too.
		if (field === INSTANCE_CHANNEL || field === INSTANCE_MAINTENANCE
			|| field === "instance.name") { relay.channelsChanged(); }
	});

	controller.hooks.instanceStatusChanged.attach(plugin.name, async (instance, prev) => {
		relay.instanceStatusChanged(viewOf(instance), prev ?? undefined, instance.status);
	});

	controller.hooks.hostConnectionEvent.attach(plugin.name, async (connection, event) => {
		relay.hostEvent(controller.hosts.get(connection.id)?.name ?? String(connection.id), event);
	});

	controller.hooks.shutdown.attach(plugin.name, async () => {
		relay.shutdown();
		await featureStore.save();
	});

	await relay.start();
}
