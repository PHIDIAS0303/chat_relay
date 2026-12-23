import type {ControllerPluginContext, InstanceRecord} from "@clusterio/controller";
import type * as lib from "@clusterio/lib";
import {Address, ValidationError} from "@clusterio/lib";
import {DiscordBot} from "./discord/index.js";
import type {InstanceView} from "./lib/channels.js";
import {
	AchievementPreviewRequest, ActiveModPackEvent, ImageExportRequest, PluginNoticesRequest, type NotificationCard,
	ApplyIconSyncRequest, IconJobRequest, IconPacksRequest, IconThumbnailsRequest, PackIconDoctorRequest,
	AppEmojiNamesRequest, PlanIconSyncRequest, checkIconPlanner, checkEmojiRemove, checkEmojiRename,
	ExternalEmojisRequest, RemoveAppIconRequest, RemoveEmojiRequest, RemoveServerIconRequest, RenameEmojiRequest,
	BotStatusRequest, ChannelCheckResult, ChannelListResult, ChatEvent, ChatFromDiscordEvent,
	CheckChannelRequest, CheckInviteRequest, InviteCheckResult, InviteNoticeEvent, ListChannelsRequest,
	ListServersRequest, mapNotices, packLabel, ServerListResult, TestNotificationRequest,
} from "./index.js";
import {previewIconLookup} from "./lib/achievements.js";
import {exportedIconLookup} from "./lib/exportedIcons.js";
import {connectGraphics} from "./lib/graphics.js";
import {IconJobs} from "./lib/iconJobs.js";
import {IconSync} from "./lib/iconSync.js";
import {IconDoctorRequest} from "./lib/iconReport.js";
import {watchIcons} from "./lib/iconWatcher.js";
import {availableIconPacks, previewPack, SAMPLE_ACHIEVEMENT_ID, SAMPLE_TECHNOLOGY_ID} from "./lib/iconPack.js";
import {inviteOf, inviteServerName, inviteUrl} from "./lib/invites.js";
import {AtlasClient} from "./lib/atlas.js";
import {formatPings} from "./lib/pings.js";
import {secondsOf, type InstanceDetails} from "./lib/messages.js";
import {
	auditChange, DEFAULT_SERVER, TO_DISCORD, TO_GAME,
	DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, INSTANCE_CHANNEL, INSTANCE_MAINTENANCE,
	GAME_PREFIX, INVITE, NOTICE_FIELDS, NOTICE_TEMPLATES, PING_COORDINATES, PLAYER_CHAT,
	SEPARATE_MAINTENANCE, TEMPLATE, TOKEN,
} from "./lib/settings.js";
import {TokenBuckets} from "./lib/buckets.js";
import {sampleInstance, sampleRoute} from "./lib/samples.js";
import {sendTestNotification} from "./lib/testNotification.js";
import {Relay} from "./relay.js";
import {discoverNotices} from "./lib/pluginEvents.js";
import {PLUGIN_NOTIFICATIONS, storedChoices} from "./lib/pluginSettings.js";

// Controller-side half of the chat relay: it hands the cluster to the relay (relay.ts), tells it
// what happens there, and answers what the dashboard asks.
//

// The controller settings that are only checked, with nothing to reconnect, when one changes.
const SETTINGS_CHECKED: ReadonlySet<string> = new Set([
	TEMPLATE, PLAYER_CHAT, INVITE, ...NOTICE_TEMPLATES,
]);

export default async function(context: ControllerPluginContext) {
	const {controller, logger, plugin} = context;

	const hostOf = (instance: Readonly<InstanceRecord>) => {
		const id = instance.config.get("instance.assigned_host");
		return typeof id === "number" ? controller.hosts.get(id)?.name : undefined;
	};
	const sessions = new Map<number, InstanceDetails>();
	controller.handle(ActiveModPackEvent, async (event: ActiveModPackEvent, src: lib.Address) => {
		const instance = controller.instances.get(src.id);
		if (instance && instance.status !== "deleted" && event.modPack.trim()) {
			sessions.set(src.id, {...sessions.get(src.id), modPack: event.modPack.trim()});
		}
	});
	const routeOf = (instance: Readonly<InstanceRecord>): InstanceView => ({
		id: instance.id,
		name: instance.config.get("instance.name"),
		hostName: hostOf(instance),
		running: instance.status === "running",
		channel: instance.config.get(INSTANCE_CHANNEL),
		maintenance: instance.config.get(INSTANCE_MAINTENANCE),
	});

	// The connection to Discord. A line that is written there arrives at the relay.
	const bot = new DiscordBot(logger, message => relay.receive(message), () => relay.gatewayLost());

	const graphics = await connectGraphics(context);
	const images = exportedIconLookup("static", graphics);
	const defaultPackId = () => controller.config.get("controller.default_mod_pack_id");
	const packById = (id: number | null) => (id === null ? undefined : controller.modPacks.get(id));
	const configuredPack = (instance: Readonly<InstanceRecord>) => (
		packById(instance.config.get("factorio.mod_pack_id") ?? defaultPackId())
	);
	const viewOf = (instance: Readonly<InstanceRecord>, ending = false): InstanceView => {
		const runtime = instance.status === "running" ? instance : undefined;
		const session = runtime || ending || instance.status === "stopping" ? sessions.get(instance.id) : undefined;
		const details = {
			version: runtime?.factorioVersion || session?.version || instance.config.get("factorio.version"),
			port: runtime?.gamePort ?? session?.port ?? instance.config.get("factorio.game_port"),
			whitelist: instance.config.get("factorio.enable_whitelist"),
			modPack: session?.modPack ?? packLabel(configuredPack(instance)?.name),
		};
		return {...routeOf(instance), details};
	};
	// Never substitute another pack's artwork for a live modded prototype.
	const instancePack = (id: number) => {
		const instance = controller.instances.get(id);
		if (!instance || instance.status === "deleted" || instance.config.get("instance.is_template")) {
			return undefined;
		}
		return configuredPack(instance);
	};
	let pluginNotices = storedChoices(controller.config.get(PLUGIN_NOTIFICATIONS));
	const relay = new Relay(bot, {
		refreshIcons: () => iconWatcher.connected(),
		refreshServerIcons: () => serverWatcher.changed(),
		itemNames: async id => await images.itemNames(instancePack(id)) ?? new Map(),
		emoji: (id, category, prototype, serverId) => (
			icons.lookup(id, {category, id: prototype}, serverId)
		),
		config: () => ({
			pluginNotices,
			token: controller.config.get(TOKEN) ?? undefined,
			pingMode: controller.config.get(PING_COORDINATES),
			defaultServer: controller.config.get(DEFAULT_SERVER),
			toGame: controller.config.get(TO_GAME),
			toDiscord: controller.config.get(TO_DISCORD),
			defaultChannel: controller.config.get(DEFAULT_CHANNEL),
			maintenance: controller.config.get(SEPARATE_MAINTENANCE) ? {
				defaultChannel: controller.config.get(DEFAULT_MAINTENANCE),
				selected: mapNotices(item => controller.config.get(item.maintenanceField)),
				both: mapNotices(item => controller.config.get(item.bothField)),
			} : null,
			template: controller.config.get(TEMPLATE),
			playerChat: controller.config.get(PLAYER_CHAT),
			invite: controller.config.get(INVITE),
			notices: mapNotices(item => controller.config.get(item.field)),
			noticeTemplates: mapNotices(item => controller.config.get(item.templateField)),
		}),
		instances: () => {
			const instances: InstanceView[] = [];
			for (const instance of controller.instances.values()) {
				// A template is never started, so it has no chat and needs no channel of its own.
				if (instance.status === "deleted" || instance.config.get("instance.is_template")) { continue; }
				instances.push(routeOf(instance));
			}
			return instances;
		},
		print: async (instanceId, authorName, message) => {
			const prefix = controller.config.get(GAME_PREFIX) ?? "";
			await controller.sendTo({instanceId}, new ChatFromDiscordEvent(authorName, message, prefix));
		},
	}, logger);

	const atlas = new AtlasClient(process.env, text => logger.warn(text));

	const shutdown = new AbortController();
	const icons = new IconSync({
		directory: controller.config.get("controller.database_directory"),
		session: () => bot.emojiSession(),
		pack: instancePack, packById,
		mayManage: (operator, target, serverId) => {
			const user = controller.users.get(operator);
			if (!user || user.isDeleted) { return false; }
			checkIconPlanner(user, typeof target !== "number", serverId);
			return true;
		},
	}, images);
	controller.handle(IconDoctorRequest, (request: IconDoctorRequest) => icons.doctor(request.instanceId));
	controller.handle(IconPacksRequest, async () => {
		const available = await images.available(controller.modPacks.values());
		return availableIconPacks(defaultPackId(), controller.modPacks.values(), available)
			.map(({id, name}) => ({id, name}));
	});
	controller.handle(PackIconDoctorRequest, ({packId, serverId}: PackIconDoctorRequest) => (
		icons.doctor({packId}, serverId)
	));
	controller.handle(IconThumbnailsRequest, ({target, selection, revision}: IconThumbnailsRequest) => (
		icons.thumbnails(target, selection, revision)
	));
	const lastDrift = new Map<string | undefined, string>();
	const scan = async (ids: number[], serverId?: string) => {
		const reports = await icons.scan(ids, serverId);
		const drift = reports.filter(r => r.exitCode && (r.usable !== null || r.pending))
			.map(r => `pack ${r.packId} (${r.steps.join(" ")})`).join(", ");
		if (!drift) { lastDrift.delete(serverId); return; }
		if (drift !== lastDrift.get(serverId)) {
			const scope = serverId ? `server ${serverId}, ` : "";
			logger.warn(`[Chat Relay] Check item icons for ${scope}${drift}`);
			lastDrift.set(serverId, drift);
		}
	};
	const refreshFailed = () => logger.warn("[Chat Relay] Could not refresh item icons. Retrying later.");
	const reconcile = process.env.CHAT_RELAY_ICON_RECONCILE !== "false";
	const iconWatcher = watchIcons(async () => {
		if (!bot.emojiSession()) { return; }
		const ids = [...controller.instances.values()]
			.filter(i => i.status !== "deleted" && !i.config.get("instance.is_template"))
			.map(i => i.id);
		if (ids.length) { await scan(ids); }
	}, refreshFailed, shutdown.signal, reconcile);
	// Channel checks finish after authentication. Never query servers just because the bot joined them.
	const serverWatcher = watchIcons(async () => {
		const session = bot.emojiSession();
		if (!session) { return; }
		const registered = await icons.registeredServers();
		const routes = relay.iconServers();
		for (const serverId of registered) {
			if (shutdown.signal.aborted || session !== bot.emojiSession()) { return; }
			const ids = routes.get(serverId);
			if (!ids) { continue; }
			try { await scan(ids, serverId); } catch { refreshFailed(); }
		}
	}, refreshFailed, shutdown.signal, reconcile);
	const iconsChanged = () => {
		iconWatcher.changed();
		serverWatcher.changed();
	};
	if (reconcile) {
		controller.hooks.modPacksUpdated.attach(plugin.name, async () => iconsChanged());
		images.onChange(iconsChanged);
	}
	const operatorId = (src: lib.Address) => {
		if (src.type !== Address.control) { throw new Error("Icon management requires a control connection"); }
		const operator = controller.wsServer.controlConnections.get(src.id)?.user.id;
		if (!operator) { throw new Error("Missing icon operator"); }
		return operator;
	};
	const emojiAccess = (src: lib.Address, check: typeof checkEmojiRename, serverId?: string) => {
		const operator = operatorId(src);
		return () => {
			const user = controller.users.get(operator);
			if (!user || user.isDeleted || operator !== operatorId(src) || shutdown.signal.aborted) {
				throw new ValidationError("Emoji management unavailable");
			}
			check(user, serverId);
		};
	};
	controller.handle(ExternalEmojisRequest, ({serverId}: ExternalEmojisRequest, src: lib.Address) => (
		icons.external(emojiAccess(src, checkEmojiRename, serverId), serverId)
	));
	controller.handle(RenameEmojiRequest, (request: RenameEmojiRequest, src: lib.Address) => (
		icons.rename(emojiAccess(src, checkEmojiRename, request.serverId), request)
	));
	controller.handle(RemoveAppIconRequest, (request: RemoveAppIconRequest, src: lib.Address) => (
		icons.removeAppIcon(emojiAccess(src, RemoveAppIconRequest.permission), request)
	));
	controller.handle(RemoveServerIconRequest, (request: RemoveServerIconRequest, src: lib.Address) => (
		icons.removeServerIcon(emojiAccess(src, RemoveServerIconRequest.permission), request)
	));
	controller.handle(RemoveEmojiRequest, (request: RemoveEmojiRequest, src: lib.Address) => (
		icons.remove(emojiAccess(src, checkEmojiRemove, request.serverId), request)
	));
	controller.handle(AppEmojiNamesRequest, (request: AppEmojiNamesRequest, src: lib.Address) => (
		icons.names(emojiAccess(src, checkEmojiRename), request)
	));
	controller.handle(PlanIconSyncRequest, async (request: PlanIconSyncRequest, src: lib.Address) => {
		const operator = operatorId(src);
		const plan = await icons.plan(operator, request.target, request.selection, request.serverId);
		const scope = plan.serverId ? ` on server ${plan.serverId}` : "";
		logger.verbose(`[Chat Relay] ${operator} checked pack ${plan.packId} for application ${plan.applicationId}` +
			`${scope} (${plan.creates} uploads, plan ${plan.id.slice(0, 8)}).`);
		return plan;
	});
	const jobs = new IconJobs(icons, (operator, job) => {
		const prefix = `[Chat Relay] Icon sync ${job.id.slice(0, 8)} by ${operator}`;
		const scope = job.serverId ? ` on server ${job.serverId}` : "";
		const summary = `${prefix}${scope} ${job.state} (${job.created} created).`;
		if (job.state === "failed") { logger.warn(summary); } else { logger.verbose(summary); }
	});
	controller.handle(ApplyIconSyncRequest, async (request: ApplyIconSyncRequest, src: lib.Address) => (
		jobs.start(operatorId(src), request.reviewId)
	));
	controller.handle(IconJobRequest, async (request: IconJobRequest, src: lib.Address) => ({
		job: jobs.status(operatorId(src), request.cancelId),
	}));

	controller.handle(ChatEvent, async (request: ChatEvent, src: lib.Address) => {
		// The address the event arrived from says which instance sent it. The name in
		// the payload is only what that instance called itself when it queued the line.
		const instance = controller.instances.get(src.id);
		if (!instance) { return; }

		// A line is stamped by the instance when it is said, and may arrive later. A stamp that
		// names no moment is from an instance on an older version: the line is given the time now.
		// See docs/compatibility.md.
		const seconds = secondsOf(request.datetime) ?? Math.floor(Date.now() / 1000);
		const currentPack = () => instancePack(src.id);
		let card: NotificationCard | undefined;
		if (request.kind === "ACHIEVEMENT" && request.achievement) {
			card = request.achievement;
			const icon = card.id && await images.icon(currentPack, "achievement", card.id);
			if (icon) { card = {...card, icon}; }
		} else if (request.kind === "RESEARCH" && request.technology) {
			const researchIcon = await images.icon(currentPack, "technology", request.technology);
			if (researchIcon) { card = {researchIcon}; }
		}
		const previewsEnabled = () => controller.config.get(PING_COORDINATES) === "map-preview";
		const point = request.atlasWorld && previewsEnabled() && formatPings(request, "map-preview").point;
		const map = point && request.atlasWorld ? atlas.forPing({
			point, instanceId: src.id, worldId: request.atlasWorld, sentAt: Date.parse(request.datetime),
		}, previewsEnabled) : undefined;
		await relay.chat(viewOf(instance), seconds, request.message, request.kind, card, map);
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
	const samplePack = async () => {
		const available = await images.available(controller.modPacks.values());
		return previewPack(packById(defaultPackId()), controller.modPacks.values(), available);
	};
	controller.handle(ImageExportRequest, async () => {
		const pack = await samplePack();
		return {...await images.preview(pack), pack: pack?.name};
	});
	const sampleIcon = async () => {
		const icon = await images.icon(await samplePack(), "achievement", SAMPLE_ACHIEVEMENT_ID);
		return icon ?? installedIcon();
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
		const selected = instance();
		await sendTestNotification(bot, request, selected?.name ?? "Nauvis Hub", route, async () => {
			if (request.kind === "ACHIEVEMENT") { return sampleIcon(); }
			return images.icon(await samplePack(), "technology", SAMPLE_TECHNOLOGY_ID);
		}, selected ? selected.hostName : "Example host", selected ? selected.details : sampleInstance);
		const destinations = request.both
			? `${request.chat} and ${request.maintenance}` : request.maintenance ?? request.chat;
		logger.info(`[Chat Relay] Sent ${request.kind} test to ${destinations}`);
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
		if (change) { logger.verbose(`[Chat Relay] Settings changed ${change}`); }
	};
	controller.config.on("fieldChanged", (field, curr, prev) => {
		audit("Controller", field, curr, prev);
		if (field === TOKEN) {
			relay.tokenChanged();
		} else if (field === "controller.default_mod_pack_id") {
			iconsChanged();
		} else if (field === DEFAULT_CHANNEL || field === DEFAULT_SERVER || field === TO_GAME || field === TO_DISCORD
			|| field === DEFAULT_MAINTENANCE
			|| field === SEPARATE_MAINTENANCE) {
			relay.channelsChanged();
		} else if (NOTICE_FIELDS.includes(field) || field === PLUGIN_NOTIFICATIONS) {
			if (field === PLUGIN_NOTIFICATIONS) { pluginNotices = storedChoices(curr); }
			relay.noticesChanged();
		} else if (SETTINGS_CHECKED.has(field)) {
			relay.settingsChanged();
		}
	});

	controller.hooks.instanceConfigFieldChanged.attach(plugin.name, async (instance, field, curr, prev) => {
		if (field === "factorio.mod_pack_id") { iconsChanged(); }
		audit(`${instance.config.get("instance.name")} (${instance.id})`, field, curr, prev);
		// The name is in the check lines, so a rename is a change too.
		if (field === INSTANCE_CHANNEL || field === INSTANCE_MAINTENANCE
			|| field === "instance.name") { relay.channelsChanged(); }
	});

	controller.hooks.instanceStatusChanged.attach(plugin.name, async (instance, prev) => {
		// Status records can retain old values after shutdown. Keep the final game's values only for its stop notice.
		const ending = instance.status === "stopped" && (prev === "running" || prev === "stopping");
		if (instance.status === "running") {
			sessions.set(instance.id, {
				modPack: sessions.get(instance.id)?.modPack, version: instance.factorioVersion, port: instance.gamePort,
			});
		}
		const view = viewOf(instance, ending);
		if (instance.status !== "running" && instance.status !== "stopping") { sessions.delete(instance.id); }
		relay.instanceStatusChanged(view, prev ?? undefined, instance.status);
	});

	controller.hooks.hostConnectionEvent.attach(plugin.name, async (connection, event) => {
		relay.hostEvent(controller.hosts.get(connection.id)?.name ?? String(connection.id), event);
	});

	controller.hooks.shutdown.attach(plugin.name, () => {
		shutdown.abort();
		return Promise.all([jobs.shutdown(), relay.shutdown(), images.close()]).then(() => {});
	});

	await relay.start();
	const listNotices = discoverNotices(context, (instance, key, message, active) => (
		relay.pluginNotice(viewOf(instance), key, message, active)
	), shutdown.signal);
	controller.handle(PluginNoticesRequest, () => listNotices());
}
