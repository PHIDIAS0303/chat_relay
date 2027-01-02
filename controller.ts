import type {ControllerPluginContext, InstanceRecord} from "@clusterio/controller";
import type * as lib from "@clusterio/lib";
import {Address, ValidationError} from "@clusterio/lib";
import {DiscordBot, type DiscordMessage} from "./discord/index.js";
import {registration} from "./discord/commands.js";
import {ChannelDirectory, type InstanceView} from "./lib/channels.js";
import {
	ActiveModPackEvent, ImageExportRequest, PluginNoticesRequest, type NotificationCard,
	ApplyIconSyncRequest, IconJobRequest, IconPacksRequest, IconThumbnailsRequest, PackIconDoctorRequest,
	AppEmojiNamesRequest, PlanIconSyncRequest, checkIconPlanner, checkEmojiRemove, checkEmojiRename,
	ExternalEmojisRequest, RemoveAppIconRequest, RemoveEmojiRequest, RemoveServerIconRequest, RenameEmojiRequest,
	BotStatusRequest, ChannelCheckResult, ChannelListResult, ChatEvent, ChatFromDiscordEvent,
	CheckChannelRequest, CheckInviteRequest, InviteCheckResult, InviteNoticeEvent, ListChannelsRequest,
	ListServersRequest, mapNotices, packLabel, ServerListResult, TestNotificationRequest, LayeredTestRequest,
} from "./index.js";
import {exportedIconLookup} from "./lib/exportedIcons.js";
import {connectGraphics} from "./lib/graphics.js";
import {IconJobs} from "./lib/iconJobs.js";
import {IconSync} from "./lib/iconSync.js";
import {IconDoctorRequest, type IconTarget} from "./lib/iconReport.js";
import {watchIcons} from "./lib/iconWatcher.js";
import {SAMPLE_ACHIEVEMENT_ID, SAMPLE_TECHNOLOGY_ID} from "./lib/iconPack.js";
import {inviteOf, inviteServerName, inviteUrl} from "./lib/invites.js";
import {AtlasClient} from "./lib/atlas.js";
import {AtlasShareRequest, formatPings, showsCoordinates} from "./lib/pings.js";
import {ChangedText, reasonOf, stackOf} from "./lib/diagnostics.js";
import {secondsOf, type InstanceDetails} from "./lib/messages.js";
import {oneLine} from "./lib/oneLine.js";
import {
	auditChange, DEFAULT_SERVER, TO_DISCORD, TO_GAME,
	DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, DETECT_TRANSFERS, INSTANCE_CHANNEL, INSTANCE_MAINTENANCE,
	GAME_PREFIX, INVITE, NOTICE_FIELDS, PING_COORDINATES, PING_MAPS,
	SEPARATE_MAINTENANCE, TEMPLATE, TOKEN,
} from "./lib/settings.js";
import {mapTemplates, TEMPLATES} from "./lib/templates.js";
import {
	ControllerSettingsSaveRequest, InstanceSettingsSaveRequest, type ReviewedRoute,
} from "./lib/settingsMessages.js";
import {eventSettings} from "./lib/eventReview.js";
import {applyControllerSettings, storedSettings, verifyRoute} from "./lib/settingsSave.js";
import {TokenBuckets} from "./lib/buckets.js";
import {CommandBook} from "./lib/commandBook.js";
import {CommandDesk} from "./lib/commandDesk.js";
import {
	DiscordCommandReviewRequest, DiscordCommandsRequest, RunCommandRequest, SaveDiscordCommandRequest,
} from "./lib/commandMessages.js";
import {DISCORD_COMMANDS} from "./lib/discordCommands.js";
import {FindPeopleRequest, ListRolesRequest, PeopleResult, RoleListResult} from "./lib/lookupMessages.js";
import {sampleInstance, sampleRoute} from "./lib/samples.js";
import {sendTestNotification} from "./lib/testNotification.js";
import {Relay} from "./relay.js";
import {TransferBuffer} from "./lib/transferBuffer.js";
import {discoverNotices} from "./lib/pluginEvents.js";
import {PluginTemplatesRequest, PluginTemplateSourcesRequest} from "./lib/notices.js";
import {PLUGIN_TEMPLATES, storedTemplates} from "./lib/pluginTemplates.js";
import {PLUGIN_NOTIFICATIONS, storedChoices, withDefaults} from "./lib/pluginSettings.js";

// Controller-side half of the chat relay: it hands the cluster to the relay (relay.ts), tells it
// what happens there, and answers what the dashboard asks.
//

// The controller settings that are only checked, with nothing to reconnect, when one changes.
const SETTINGS_CHECKED: ReadonlySet<string> = new Set([
	TEMPLATE, INVITE, ...Object.values(TEMPLATES).map(item => item.field),
]);

export interface ControllerDeps {
	createBot?: (...args: ConstructorParameters<typeof DiscordBot>) => DiscordBot;
}

export async function createController(context: ControllerPluginContext, deps: ControllerDeps = {}) {
	const {controller, logger, plugin} = context;
	const pending = new Set<Promise<void>>();
	const track = (delivery: Promise<void>) => {
		pending.add(delivery);
		void delivery.finally(() => { pending.delete(delivery); });
		return delivery;
	};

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
		name: oneLine(instance.config.get("instance.name")),
		hostName: hostOf(instance),
		running: instance.status === "running",
		channel: instance.config.get(INSTANCE_CHANNEL),
		maintenance: instance.config.get(INSTANCE_MAINTENANCE),
	});

	// The connection to Discord. A line that is written there arrives at the relay.
	const makeBot = deps.createBot ?? ((...args: ConstructorParameters<typeof DiscordBot>) => new DiscordBot(...args));
	const bot = makeBot(
		logger, message => relay.receive(message), () => relay.gatewayLost(), undefined, {
			ours: (name, guild) => book.get(name)?.guild === guild,
			use: use => desk.use(use),
			suggest: request => desk.suggest(request),
		},
	);

	const operatorId = (src: lib.Address) => {
		if (src.type !== Address.control) { throw new Error("This requires a control connection"); }
		const operator = controller.wsServer.controlConnections.get(src.id)?.user.id;
		if (!operator) { throw new Error("Missing control connection"); }
		return operator;
	};

	// The commands that people in Discord can run in a game.
	const commandServer = (id: number) => {
		const instance = controller.instances.get(id);
		return !instance || instance.status === "deleted" || instance.config.get("instance.is_template") ? undefined
			: {name: instance.config.get("instance.name"), running: instance.status === "running"};
	};
	const serverNames = () => {
		const names = new Map<number, string>();
		for (const {id} of controller.instances.values()) {
			const server = commandServer(id);
			if (server) { names.set(id, server.name); }
		}
		return names;
	};
	const book = new CommandBook({
		read: () => controller.config.get(DISCORD_COMMANDS),
		write: commands => { controller.config.set(DISCORD_COMMANDS, commands); },
		serverExists: id => commandServer(id) !== undefined,
		session: () => bot.commandSession,
		inspect: (guild, name, expected, signal) => bot.inspectCommand(
			guild, name, expected && registration(name, expected, serverNames()), signal,
		),
		publish: (guild, wanted, removed, signal, guard) => {
			const names = serverNames();
			const commands = Object.entries(wanted).map(([name, command]) => registration(name, command, names));
			const targets = removed.map(row => registration(row.name, row.command, names));
			return bot.updateCommands(guild, commands, targets, signal, guard);
		},
		logger,
	});
	const desk = new CommandDesk({
		command: name => book.get(name),
		server: commandServer,
		players: () => [...controller.users.values()].map(({name, instances, instanceStats}) => (
			{name, online: instances, known: instanceStats}
		)),
		run: async (instanceId, line) => await controller.sendTo({instanceId}, new RunCommandRequest(line)) as string,
	}, logger);
	controller.handle(DiscordCommandsRequest, async () => book.all());
	controller.handle(DiscordCommandReviewRequest, async ({name}: DiscordCommandReviewRequest) => {
		const commands = new Map(Object.entries(book.all()));
		const status = bot.status;
		return {
			session: status.state === "connecting" ? null : bot.commandSession, applicationId: status.userId,
			stored: commands.get(name) ?? null, count: commands.size,
		};
	});
	controller.handle(SaveDiscordCommandRequest, async (request: SaveDiscordCommandRequest, src: lib.Address) => (
		book.save(
			operatorId(src), request.name, request.command, request.expected, request.replace, request.reviewedSession,
		)
	));

	const graphics = await connectGraphics(context);
	const images = exportedIconLookup("static", graphics, text => logger.warn(text));
	const defaultPackId = () => controller.config.get("controller.default_mod_pack_id");
	const packById = (id: number | null) => (id === null ? undefined : controller.modPacks.get(id));
	const configuredPack = (instance: Readonly<InstanceRecord>) => (
		packById(instance.config.get("factorio.mod_pack_id") ?? defaultPackId())
	);
	const viewOf = (instance: Readonly<InstanceRecord>, ending = false): InstanceView => {
		const runtime = instance.status === "running" ? instance : undefined;
		const session = runtime || ending || instance.status === "stopping" ? sessions.get(instance.id) : undefined;
		const details = {
			id: instance.id, catalog: notices?.catalog,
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
	let pluginTemplates = storedTemplates(controller.config.get(PLUGIN_TEMPLATES));
	// Other plugins are read once the relay is up. Their events and variables are missing until then.
	let notices: ReturnType<typeof discoverNotices> | undefined;
	const chosenNotices = () => (
		withDefaults(pluginNotices, notices?.defaults() ?? {}, controller.config.get(SEPARATE_MAINTENANCE))
	);
	const relay = new Relay(bot, {
		refreshIcons: () => iconWatcher.connected(),
		refreshServerIcons: () => serverWatcher.changed(),
		itemNames: async id => await images.itemNames(instancePack(id)) ?? new Map(),
		emoji: (id, category, prototype, serverId) => (
			icons.lookup(id, {category, id: prototype}, serverId)
		),
		config: () => ({
			pluginNotices: chosenNotices(),
			token: controller.config.get(TOKEN) ?? undefined,
			pingMode: controller.config.get(PING_COORDINATES),
			pingMaps: controller.config.get(PING_MAPS),
			defaultServer: controller.config.get(DEFAULT_SERVER),
			toGame: controller.config.get(TO_GAME),
			toDiscord: controller.config.get(TO_DISCORD),
			commands: Object.keys(controller.config.get(DISCORD_COMMANDS)).length > 0,
			defaultChannel: controller.config.get(DEFAULT_CHANNEL),
			maintenance: controller.config.get(SEPARATE_MAINTENANCE) ? {
				defaultChannel: controller.config.get(DEFAULT_MAINTENANCE),
				selected: mapNotices(item => controller.config.get(item.maintenanceField)),
				both: mapNotices(item => controller.config.get(item.bothField)),
			} : null,
			template: controller.config.get(TEMPLATE),
			templates: mapTemplates(item => controller.config.get(item.field)),
			invite: controller.config.get(INVITE),
			notices: mapNotices(item => controller.config.get(item.field)),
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
		warn: text => logger.warn(text),
	}, images);
	controller.handle(IconDoctorRequest, (request: IconDoctorRequest) => icons.doctor(request.instanceId));
	// Cluster-wide previews and approvals never enumerate or promote an exceptional pack.
	const samplePack = async () => {
		const pack = packById(defaultPackId());
		if (!pack || !await images.prepare(pack)) { return undefined; }
		return pack.id === defaultPackId() && !pack.isDeleted ? pack : undefined;
	};
	controller.handle(IconPacksRequest, async () => {
		const pack = await samplePack();
		return pack ? [{id: pack.id, name: pack.name}] : [];
	});
	controller.handle(PackIconDoctorRequest, ({packId, serverId}: PackIconDoctorRequest) => (
		icons.doctor({packId}, serverId)
	));
	controller.handle(IconThumbnailsRequest, ({target, selection, revision, size}: IconThumbnailsRequest) => (
		icons.thumbnails(target, selection, revision, size)
	));
	const lastDrift = new Map<string | undefined, string>();
	const refreshes = new ChangedText<string>(text => logger.warn(text));
	const scan = async (targets: IconTarget[], serverId?: string) => {
		const reports = await icons.scan(targets, serverId, "reconcile");
		refreshes.forget(serverId ? `server ${serverId}` : "application");
		const drift = reports.filter(r => r.exitCode && (r.usable !== null || r.pending))
			.map(r => `pack ${r.packId} (${r.steps.join(" ")})`).join(", ");
		if (!drift) { lastDrift.delete(serverId); return; }
		if (drift !== lastDrift.get(serverId)) {
			const scope = serverId ? `server ${serverId}, ` : "";
			logger.warn(`[Chat Relay] Check item icons for ${scope}${drift}`);
			lastDrift.set(serverId, drift);
		}
	};
	const refreshFailed = (scope: string, err: unknown) => refreshes.report(scope,
		`[Chat Relay] Could not refresh item icons. Retrying later. Reason: ${scope}, ${reasonOf(err)}`);
	const reconcile = process.env.CHAT_RELAY_ICON_RECONCILE !== "false";
	const iconWatcher = watchIcons(async () => {
		if (!bot.emojiSession()) { return; }
		const targets: IconTarget[] = [...controller.instances.values()]
			.filter(i => i.status !== "deleted" && !i.config.get("instance.is_template"))
			.map(i => i.id);
		// The dashboard can manage the default pack before any instance uses it.
		const pack = packById(defaultPackId());
		if (pack && !pack.isDeleted) { targets.push({packId: pack.id}); }
		if (targets.length) { await scan(targets); }
	}, err => refreshFailed("application", err), shutdown.signal, reconcile);
	// Channel checks finish after authentication. Never query servers just because the bot joined them.
	const serverWatcher = watchIcons(async () => {
		const session = bot.emojiSession();
		if (!session) { return; }
		const registered = await icons.registeredServers();
		refreshes.forget("servers");
		const routes = relay.iconServers();
		for (const serverId of registered) {
			if (shutdown.signal.aborted || session !== bot.emojiSession()) { return; }
			const ids = routes.get(serverId);
			if (!ids) { continue; }
			try { await scan(ids, serverId); } catch (err) { refreshFailed(`server ${serverId}`, err); }
		}
	}, err => refreshFailed("servers", err), shutdown.signal, reconcile);
	const iconsChanged = () => {
		iconWatcher.changed();
		serverWatcher.changed();
	};
	if (reconcile) {
		controller.hooks.modPacksUpdated.attach(plugin.name, async () => iconsChanged());
		images.onChange(iconsChanged);
	}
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
	const jobs = new IconJobs(icons, (operator, job, cause) => {
		const prefix = `[Chat Relay] Icon sync ${job.id.slice(0, 8)} by ${operator}`;
		const scope = job.serverId ? ` on server ${job.serverId}` : "";
		const summary = `${prefix}${scope} ${job.state} (${job.created} created).`;
		if (job.state === "failed") {
			logger.warn(`${summary} Reason: ${reasonOf(cause)}`);
		} else { logger.verbose(summary); }
	});
	controller.handle(ApplyIconSyncRequest, async (request: ApplyIconSyncRequest, src: lib.Address) => (
		jobs.start(operatorId(src), request.reviewId)
	));
	controller.handle(IconJobRequest, async (request: IconJobRequest, src: lib.Address) => ({
		job: jobs.status(operatorId(src), request.cancelId),
	}));

	const transfers = new TransferBuffer(
		relay.presence.snapshot, relay.presence.deliver,
		err => logger.warn(`[Chat Relay] Could not post a join or leave:\n${stackOf(err)}`),
	);
	// A connector may replay unacknowledged frames just after a resume, outside the instance queue.
	const resumingUntil = new Map<number, number>();

	controller.handle(ChatEvent, async (request: ChatEvent, src: lib.Address) => {
		// The address the event arrived from says which instance sent it. The name in
		// the payload is only what that instance called itself when it queued the line.
		const instance = controller.instances.get(src.id);
		if (!instance || instance.status === "deleted" || instance.config.get("instance.is_template")) { return; }

		// A line is stamped by the instance when it is said, and may arrive later. A stamp that
		// names no moment is from an instance on an older version: the line is given the time now.
		// See docs/compatibility.md.
		const seconds = secondsOf(request.datetime) ?? Math.floor(Date.now() / 1000);
		const view = viewOf(instance);
		const host = instance.config.get("instance.assigned_host");
		const replay = host !== null && (resumingUntil.get(host) ?? 0) > performance.now();
		const enabled = controller.config.get(DETECT_TRANSFERS) && !replay;
		const current = request.actor ? relay.captureRoute(view, request.kind) : undefined;
		await transfers.receive(view, request, seconds, enabled, async () => {
			const currentPack = () => instancePack(src.id);
			let card: NotificationCard | undefined;
			if (request.kind === "ACHIEVEMENT" && request.achievement) {
				const {id, title, description} = request.achievement;
				card = {id, title, description};
				const icon = card.id && await images.icon(currentPack, "achievement", card.id);
				if (icon) { card = {...card, icon}; }
			} else if (request.kind === "RESEARCH" && request.technology) {
				const researchIcon = await images.icon(currentPack, "technology", request.technology);
				if (researchIcon) { card = {researchIcon}; }
			}
			const previewsEnabled = () => controller.config.get(PING_MAPS)
				&& showsCoordinates(controller.config.get(PING_COORDINATES));
			const point = request.atlasWorld && previewsEnabled() && formatPings(request, "coordinates").point;
			const map = point && request.atlasWorld ? atlas.forPing({
				point, instanceId: src.id, worldId: request.atlasWorld, sentAt: Date.parse(request.datetime),
			}, previewsEnabled) : undefined;
			// A previous announcement or artwork lookup may have delayed this line.
			if (current && !current()) { return; }
			await relay.chat(view, seconds, request.message, request.kind, card, map, request.values);
		});
	});

	// The top of the plugin's page: whether the token that is stored works.
	controller.handle(BotStatusRequest, async () => relay.botStatus());

	controller.handle(AtlasShareRequest, async () => atlas.configuredFor(id => {
		const instance = controller.instances.get(id);
		if (!instance || instance.status === "deleted" || instance.config.get("instance.is_template")) { return null; }
		return new ChannelDirectory(controller.config.get(DEFAULT_CHANNEL), []).channelFor(routeOf(instance));
	}));

	controller.handle(ImageExportRequest, async () => {
		const pack = await samplePack();
		return {...await images.preview(pack), pack: pack?.name};
	});
	const tests = new TokenBuckets(4, 0.5, () => {});
	const testMessage = async (request: TestNotificationRequest, src: lib.Address) => {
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
		const warn = (text: string) => logger.warn(text);
		await sendTestNotification(bot, request, selected?.name ?? "Nauvis Hub", route, warn, async () => {
			const pack = () => packById(defaultPackId());
			return request.kind === "ACHIEVEMENT" ? images.icon(pack, "achievement", SAMPLE_ACHIEVEMENT_ID)
				: images.icon(pack, "technology", SAMPLE_TECHNOLOGY_ID);
		}, selected ? selected.hostName : "Example host", selected ? selected.details : sampleInstance);
		const destinations = request.both
			? `${request.chat} and ${request.maintenance}` : request.maintenance ?? request.chat;
		logger.info(`[Chat Relay] Sent ${request.kind} test to ${destinations}`);
	};
	controller.handle(TestNotificationRequest, testMessage);
	controller.handle(LayeredTestRequest, testMessage);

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
	controller.handle(FindPeopleRequest, async ({server, text}: FindPeopleRequest) => {
		const people = await bot.findPeople(server, text);
		return new PeopleResult(people !== null, people ?? []);
	});

	controller.handle(ListRolesRequest, async ({server}: ListRolesRequest) => {
		const roles = await bot.listRoles(server);
		return new RoleListResult(roles !== null, roles ?? []);
	});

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
		} catch {
			logger.warn(`[Chat Relay] Could not send the Discord invite to instance ${instance.id}.`);
		}
	});

	const audit = (owner: string, field: string, curr: unknown, prev: unknown) => {
		const change = auditChange(owner, field, curr, prev);
		if (change) { logger.verbose(`[Chat Relay] Settings changed ${change}`); }
	};
	controller.config.on("fieldChanged", (field, curr, prev) => {
		audit("Controller", field, curr, prev);
		if (field === DETECT_TRANSFERS) {
			if (!curr) { transfers.flush(); }
		} else if (field === TOKEN) {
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
		} else if (field === DISCORD_COMMANDS) {
			relay.commandsChanged();
		} else if (field === PLUGIN_TEMPLATES) {
			pluginTemplates = storedTemplates(curr);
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
		if (!view.running) { transfers.flush(instance.id); }
		if (instance.status !== "running" && instance.status !== "stopping") { sessions.delete(instance.id); }
		// Clusterio waits for this hook. A status change must not wait for Discord, and neither must a host handshake.
		void track(relay.instanceStatusChanged(view, prev ?? undefined, instance.status));
	});

	controller.hooks.hostConnectionEvent.attach(plugin.name, async (connection, event) => {
		if (event === "resume") {
			resumingUntil.set(connection.id, performance.now() + 2000);
		} else if (event === "drop" || event === "close") {
			resumingUntil.delete(connection.id);
			for (const instance of controller.instances.values()) {
				if (instance.config.get("instance.assigned_host") === connection.id) { transfers.flush(instance.id); }
			}
		}
		void track(relay.hostEvent(oneLine(controller.hosts.get(connection.id)?.name ?? String(connection.id)), event));
	});

	controller.hooks.shutdown.attach(plugin.name, async () => {
		await transfers.drain();
		shutdown.abort();
		return Promise.all([jobs.shutdown(), relay.shutdown(), images.close()]).then(() => {});
	});

	await relay.start();
	const offered = discoverNotices(context, (instance, key, message, active) => (
		track(relay.pluginNotice(viewOf(instance), key, message, active))
	), shutdown.signal, () => pluginTemplates, key => chosenNotices()[key]?.enabled === true);
	notices = offered;
	controller.handle(PluginNoticesRequest, () => offered());
	controller.handle(PluginTemplatesRequest, () => offered.offers());
	controller.handle(PluginTemplateSourcesRequest, () => offered.offers(true));
	function reviewedInstance(route: ReviewedRoute, fields?: Record<string, string>) {
		const instance = controller.instances.getForRequest(route.instanceId);
		const {config} = instance;
		verifyRoute(route, oneLine(config.get("instance.name")), config.toRemote("control"), fields);
		return instance;
	}
	controller.handle(ControllerSettingsSaveRequest, async (request: ControllerSettingsSaveRequest) => {
		if (request.eventReview) {
			const {key, fingerprint} = request.eventReview;
			const sources = await offered.offers(true);
			// Read the current settings and commit without yielding to another admin's save.
			const current = eventSettings(sources, controller.config.toRemote("control"));
			const event = current.events.find(row => row.key === key);
			if (!event || current.review(event).fingerprint !== fingerprint) {
				throw new ValidationError("The event changed. Review the edit again.");
			}
		}
		for (const route of request.routes ?? []) { reviewedInstance(route); }
		return applyControllerSettings(controller.config, request);
	});
	controller.handle(InstanceSettingsSaveRequest, async (request: InstanceSettingsSaveRequest) => {
		// Match Clusterio's instance config write, with no await between comparison and commit.
		const instance = reviewedInstance(request, request.fields);
		const {config} = instance;
		try {
			for (const [field, value] of Object.entries(request.fields)) {
				config.stage(field as keyof lib.InstanceConfigFields, value, "control");
			}
			const staged = config.staging;
			controller.instances.checkInheritance(
				config, staged.get("instance.is_template"), staged.get("instance.template_id"),
			);
			config.commitStaging();
			for (const field of Object.keys(request.fields)) { controller.instances.overrideField(instance, field); }
		} finally {
			config.revertStaging();
		}
		const stored = storedSettings(request.instanceId, request.fields, config.toRemote("control"));
		await controller.instanceConfigUpdated(instance);
		return stored;
	});
	// A default can need the maintenance channels, which were checked without it.
	void offered.ready.then(() => { if (Object.keys(offered.defaults()).length) { relay.noticesChanged(); } });
	return {
		bot,
		receiveDiscord: (message: DiscordMessage) => relay.receive(message),
		async whenIdle() {
			while (pending.size) { await Promise.all([...pending]); }
		},
	};
}

export default async function(context: ControllerPluginContext) {
	await createController(context);
}
