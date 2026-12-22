import {useContext, useEffect, useState} from "react";
import {useSearchParams} from "react-router-dom";
import {BellOutlined, InfoCircleOutlined, LinkOutlined, MessageOutlined} from "@ant-design/icons";
import {Button, Checkbox, Space, Spin, Switch, Tabs, Tooltip, Typography} from "antd";
import {BotActions, BotRow, type BotRowProps} from "./Bot.js";
import {ControlContext, PageHeader, PageLayout, useAccount, useInstances} from "@clusterio/web_ui";
import {
	CHECK_CHANNEL_PERMISSION, MANAGE_ICONS_PERMISSION, mapNotices, NOTICES, PluginNoticesRequest,
	SERVER_EMOJI_PERMISSION, type PluginNotice,
} from "../index.js";
import {choices, disabled, MAX_PLUGIN_NOTICES, PLUGIN_NOTIFICATIONS} from "../lib/pluginSettings.js";
import {EmojiTab} from "./EmojiTab.js";
import {DEFAULT_PING_MODE, parsePingMode} from "../lib/pings.js";
import {useImageExport} from "./ImageExport.js";
import {
	TO_DISCORD, TO_GAME, GAME_PREFIX, INVITE, PING_COORDINATES, PLAYER_CHAT, SEPARATE_MAINTENANCE, TEMPLATE, TOKEN,
} from "../lib/settings.js";
import {isDiscordId} from "../lib/channels.js";
import {useLookup} from "./SelectById.js";
import {ALL_SERVERS, LookupContext, type Lookups} from "./DiscordLookupContext.js";
import {useChannelRouting, type Row} from "./useChannelRouting.js";
import {Channels} from "./Channels.js";
import {SettingsReview} from "./SettingsReview.js";
import {useDiscord} from "./useDiscord.js";
import {InviteField} from "./InviteInput.js";
import {GamePrefixField} from "./GamePrefixField.js";
import {TemplateField} from "./TemplateInput.js";
import {useRelaySettings, type RelaySettings} from "./useRelaySettings.js";

const {Paragraph} = Typography;

const notifications = Object.values(NOTICES).filter(item => item !== NOTICES.LEAVE);

const DEFAULT_ROW: Row = {key: "default", owner: null, name: "Default"};

function usePluginNotices(read: boolean) {
	const control = useContext(ControlContext);
	const [events, setEvents] = useState<PluginNotice[]>([]);
	useEffect(() => {
		if (!read) { return; }
		let generation = 0;
		const refresh = async () => {
			generation += 1;
			const request = generation;
			try {
				const result = await control.send(new PluginNoticesRequest());
				if (request === generation) { setEvents(result); }
			} catch {
				if (request === generation) { setEvents([]); }
			}
		};
		void refresh();
		window.addEventListener("focus", refresh);
		return () => { generation += 1; window.removeEventListener("focus", refresh); };
	}, [control, read]);
	return events;
}

function useRelayPermissions() {
	const account = useAccount();
	const canReadController = Boolean(account.hasPermission("core.controller.get_config"));
	const canWriteController = Boolean(account.hasPermission("core.controller.update_config"));
	const canReadInstances = Boolean(account.hasPermission("core.instance.get_config"));
	const canWriteInstances = Boolean(account.hasPermission("core.instance.update_config"));
	const canAskBot = Boolean(account.hasPermission(CHECK_CHANNEL_PERMISSION));
	return {
		canReadController, canWriteController, canReadInstances, canWriteInstances, canAskBot,
		mayWrite: canWriteController || canWriteInstances,
		canChooseServer: canAskBot && canReadController && canWriteController,
		showBot: canReadController || canWriteController,
	};
}

/** Keep one Clusterio page mounted so navigation and Back preserve drafts. */
function useEmojiNavigation(lookups: Lookups, canEdit: boolean, canRead: boolean, botName?: string | null) {
	const [params, navigate] = useSearchParams();
	const account = useAccount();
	const tab = canRead && params.get("tab") === "emojis" ? "emojis" : "settings";
	const servers = Boolean(canEdit && account.hasPermission(MANAGE_ICONS_PERMISSION)
		&& account.hasPermission(SERVER_EMOJI_PERMISSION) && account.hasPermission("core.mod_pack.list"));
	const requested = params.get("server");
	const serverId = servers && requested && isDiscordId(requested) ? requested : undefined;
	const list = useLookup(lookups.servers, servers && tab === "emojis" ? ALL_SERVERS : null);
	const guilds = list?.state === "answered" && list.result.listed ? list.result.servers : [];
	const name = serverId ? guilds.find(s => s.id === serverId)?.name ?? "Discord server" : botName || "Discord app";
	function location(active: string, server?: string) {
		const next = new URLSearchParams(params);
		if (active === "emojis") { next.set("tab", active); } else { next.delete("tab"); }
		if (server) { next.set("server", server); } else { next.delete("server"); }
		return next;
	}
	const path = (active: string) => `?${location(active)}`;
	const nav = tab === "settings" ? [{name: "Chat Relay"}] : [
		{name: "Chat Relay", path: path("settings")}, {name: "Emojis", path: path("emojis")}, {name},
	];
	return {
		tab, nav, setTab: (active: string) => navigate(location(active, serverId)),
		destination: {
			name, serverId, guilds, servers, active: tab === "emojis",
			choose: (id?: string, replace = false) => navigate(location(tab, id), {replace}),
		},
	};
}

/**
 * The plugin's own page, and the only place in the dashboard where its settings are entered:
 * the bot token, the default Discord channel and invite with those of every instance under
 * them, and how lines are written. It edits the controller config and each instance's own
 * config, so nothing is stored twice.
 */
export default function RelayPage() {
	const {
		canReadController, canWriteController, canReadInstances, canWriteInstances, canAskBot, mayWrite, showBot,
		canChooseServer,
	} = useRelayPermissions();
	const [instances] = useInstances();
	const [rotating, setRotating] = useState(false);


	// Templates are never started, so they relay nothing.
	const relaying = canReadInstances
		? [...instances.values()]
			.filter(instance => !instance.isTemplate)
			.sort((a, b) => a.name.localeCompare(b.name))
		: [];
	const settings = useRelaySettings(relaying.map(instance => instance.id), canReadController);
	const {text, set} = settings;
	const events = usePluginNotices(canReadController);
	const preferences = choices(text(null, PLUGIN_NOTIFICATIONS));

	const instanceRows: Row[] = relaying.map(instance => ({
		key: String(instance.id), owner: instance.id, name: instance.name, unread: settings.unread.has(instance.id),
	}));
	const rows = canReadController ? [DEFAULT_ROW, ...instanceRows] : instanceRows;

	const {channelRows, separate, resetPicks} = useChannelRouting(settings, rows, {
		canReadController, canWriteController, canWriteInstances,
		pluginMaintenance: events.some(({key}) => preferences[key]?.enabled && preferences[key].maintenance),
	});
	const {bot, answered, failed, lookups, refresh, tokenStored} = useDiscord(canAskBot, channelRows);
	const {tab, setTab, nav, destination} = useEmojiNavigation(lookups,
		canChooseServer, canReadController, bot?.name);
	const {images, refreshImages} = useImageExport(canReadController);
	const typedToken = text(null, TOKEN);
	// Every edit is dropped, and the instance rows show the stored default again.
	const discard = () => {
		settings.discard();
		setRotating(false);
		resetPicks();
	};

	// Most of the page is the controller's settings, and every instance row falls back on them.
	const controllerUnread = settings.unread.has(null);
	const shown = settings.loaded && !controllerUnread;

	const preview = {
		templates: {CHAT: text(null, PLAYER_CHAT), ...mapNotices(item => text(null, item.templateField))},
		events,
		images, pingMode: parsePingMode(settings.get(null, PING_COORDINATES)) ?? DEFAULT_PING_MODE,
		rows: rows.filter(row => !row.unread),
		savedOf: settings.savedOf,
		connected: bot?.state === "connected",
		allowed: canAskBot && canWriteController,
		tokenChanged: typedToken !== null || settings.saving,
	};
	const botProps: BotRowProps = {
		bot, answered, failed, rotating, token: typedToken,
		mayWrite: canWriteController, onToken: token => set(null, TOKEN, token),
		onRotate: setRotating, images, onRecheck: () => { refresh(); refreshImages(); },
	};
	const manage = showBot && <BotActions {...botProps} />;
	const actions = mayWrite ? <SettingsReview
		extra={manage}
		settings={settings}
		rows={channelRows}
		lookups={lookups}
		bot={bot}
		onDiscard={discard}
		onTokenStored={() => {
			tokenStored();
			setRotating(false);
		}}
		onAllStored={resetPicks}
	/> : <Space wrap><span className="cr-muted">Read only</span>{manage}</Space>;

	const dashboard = (
		<LookupContext.Provider value={lookups}>
			<div className="cr-dashboard">
				{showBot && <div className="cr-connections">
					<BotRow {...botProps} />
					{canReadController && <section className="cr-panel">
						<h3><LinkOutlined /><label htmlFor="cr-invite">Player invite</label></h3>
						<InviteField
							id="cr-invite"
							value={text(null, INVITE)}
							onChange={value => set(null, INVITE, value)}
							disabled={!canWriteController}
						/>
						<p className="cr-muted">Each player gets a private invite when they join. Clear to disable.</p>
					</section>}
				</div>}

				<Channels rows={channelRows} onRetry={settings.reload}
					separate={separate}
					onSeparate={canWriteController ? enabled => set(null, SEPARATE_MAINTENANCE, enabled) : undefined}
				/>

				{canReadController && <>
					<section className="cr-panel">
						<ChatDirection settings={settings} disabled={!canWriteController} />
						<GamePrefixField
							ironPlateIcon={images?.ironPlateIcon}
							value={text(null, GAME_PREFIX) ?? ""}
							onChange={value => set(null, GAME_PREFIX, value || null)}
							disabled={!canWriteController}
						/>
						<h3><MessageOutlined /><label htmlFor="cr-template">Message template</label></h3>
						<TemplateField
							id="cr-template"
							value={text(null, TEMPLATE) ?? ""}
							onOverride={(kind, value) => set(null,
								kind === "CHAT" ? PLAYER_CHAT : NOTICES[kind].templateField, value || null)}
							onChange={value => set(null, TEMPLATE, value === "" ? null : value)}
							disabled={!canWriteController}
							onPingChange={value => set(null, PING_COORDINATES, value)}
							preview={preview}
						/>
					</section>
					<Notifications settings={settings} separate={separate} canWriteController={canWriteController}
						events={events} preferences={preferences} />
				</>}
			</div>
		</LookupContext.Provider>
	);
	const emojis = <LookupContext.Provider value={lookups}>
		<EmojiTab botProps={botProps} canAskBot={canAskBot} destination={destination} />
	</LookupContext.Provider>;
	return <PageLayout nav={nav}>
		<PageHeader title="Chat Relay" extra={shown && tab === "settings" ? actions : undefined} />
		{!settings.loaded && <Spin />}
		{settings.loaded && controllerUnread && <Paragraph type="danger">
			Couldn’t read controller settings.{" "}
			<Button type="link" size="small" className="cr-inline-link" onClick={settings.reload}>Try again</Button>
		</Paragraph>}
		{shown && (canReadController ? <Tabs activeKey={tab} onChange={setTab} items={[
			{key: "settings", label: "Settings", children: dashboard},
			{key: "emojis", label: "Emojis", children: emojis},
		]} /> : dashboard)}
	</PageLayout>;
}

type Destination = "regular" | "maintenance" | "both";
interface Routing {
	value: Destination | "mixed";
	update(value: Destination): void;
}

function chatFlow(game: boolean, discord: boolean) {
	if (game && discord) { return "both"; }
	if (game) { return "right"; }
	return discord ? "left" : "off";
}

function ChatDirection({settings, disabled: readOnly}: {settings: RelaySettings, disabled: boolean}) {
	const game = settings.get(null, TO_DISCORD) !== false;
	const discord = settings.get(null, TO_GAME) !== false;
	const flow = chatFlow(game, discord);
	const status = {
		both: "Player chat goes both ways.",
		right: "Only game chat and /shout go to Discord.",
		left: "Only Discord messages go to the game.",
		off: "Player chat is off. Enabled notifications still go to Discord.",
	}[flow];

	return <div className="cr-chat-direction">
		<h3><MessageOutlined />Player chat</h3>
		<div className="cr-chat-buttons" role="group" aria-label="Player chat direction" data-flow={flow}>
			<button type="button" id={TO_DISCORD} disabled={readOnly} aria-pressed={game}
				title="Send game chat and /shout to Discord" onClick={() => settings.set(null, TO_DISCORD, !game)}>
				Game
			</button>
			<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
				strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
				<path className="cr-to-discord" d="M3 12h18m-4.5-4.5L21 12l-4.5 4.5" />
				<path className="cr-to-game" d="M21 12H3m4.5-4.5L3 12l4.5 4.5" />
				<path className="cr-chat-off" d="M6 6l12 12M18 6L6 18" />
			</svg>
			<button type="button" id={TO_GAME} disabled={readOnly} aria-pressed={discord}
				title="Send Discord messages to the game" onClick={() => settings.set(null, TO_GAME, !discord)}>
				Discord
			</button>
		</div>
		<span role="status" className={flow === "off" ? "cr-muted" : "cr-chat-sr"}>{status}</span>
	</div>;
}

interface Choice {
	checked: boolean;
	mixed?: boolean;
	update: (value: boolean) => void;
}

function Notifications({settings, separate, canWriteController, events, preferences}: {
	settings: RelaySettings, separate: boolean, canWriteController: boolean,
	events: PluginNotice[], preferences: ReturnType<typeof choices>,
}) {
	const {get, setMany} = settings;
	const notice = (item: typeof notifications[number]) => {
		const paired = item === NOTICES.JOIN;
		const label = paired ? "Player joins and leaves" : item.label;
		const description = paired ? "Post arrivals and departures with the online count. Mixed settings stay " +
			"unchanged until you select a shared value." : item.description;
		const targets = paired ? [item, NOTICES.LEAVE] : [item];
		const destinations = targets.map(target => {
			if (!get(null, target.maintenanceField)) { return "regular"; }
			return get(null, target.bothField) ? "both" : "maintenance";
		});
		const route: Routing = {
			value: destinations.every(value => value === destinations[0]) ? destinations[0] : "mixed",
			update: value => setMany(null, Object.fromEntries(targets.flatMap(target => [
				[target.maintenanceField, value !== "regular"], [target.bothField, value === "both"],
			]))),
		};
		const choice = (key: "field") => {
			const fields = paired ? [item[key], NOTICES.LEAVE[key]] : [item[key]];
			const checked = get(null, fields[0]) === true;
			const mixed = fields.some(field => (get(null, field) === true) !== checked);
			return {
				checked: !mixed && checked, mixed,
				update: (value: boolean) => setMany(null, Object.fromEntries(fields.map(field => [field, value]))),
			};
		};
		return row({...item, label, description}, choice("field"), route);
	};
	const full = Object.keys(preferences).length >= MAX_PLUGIN_NOTICES;
	const pluginNotice = ({key, label, description}: PluginNotice) => {
		const value = preferences[key] ?? disabled;
		const update = (change: Partial<typeof value>) => {
			const next = choices({...preferences, [key]: {...value, ...change}});
			settings.set(null, PLUGIN_NOTIFICATIONS, JSON.stringify(next));
		};
		const single = value.maintenance ? "maintenance" : "regular";
		return row({field: key, label, description}, {
			checked: value.enabled, update: enabled => update({enabled}),
		}, {
			value: value.both ? "both" : single,
			update: mode => update({maintenance: mode !== "regular", both: mode === "both"}),
		}, full && !preferences[key]);
	};
	function row(item: {field: string; label: string; description: string}, enabled: Choice, route: Routing,
		atLimit = false) {
		const {label, description} = item;
		return <div className="cr-notice" key={item.field}>
			<div className="cr-notice-label">
				<label htmlFor={item.field}>{label}</label>
				<Tooltip title={description} trigger={["hover", "focus", "click"]}>
					<button type="button" className="cr-info" aria-label={`About ${label}`}>
						<InfoCircleOutlined />
					</button>
				</Tooltip>
			</div>
			{separate && <select className="cr-destination" aria-label={`Destination for ${label}`}
				value={route.value} disabled={!canWriteController || atLimit}
				onChange={event => route.update(event.target.value as Destination)}>
				{route.value === "mixed" && <option value="mixed" disabled>Mixed</option>}
				<option value="regular">Regular</option>
				<option value="maintenance">Maintenance</option>
				<option value="both">Both</option>
			</select>}
			{enabled.mixed ? <Checkbox id={item.field} aria-label={label} indeterminate
				disabled={!canWriteController} onChange={event => enabled.update(event.target.checked)}>
				Mixed
			</Checkbox> : <Switch
				id={item.field}
				aria-label={label}
				checked={enabled.checked}
				disabled={!canWriteController || atLimit}
				onChange={enabled.update}
			/>}
		</div>;
	}

	return <section className="cr-panel">
		<h3><BellOutlined />Notifications</h3>
		{separate && <p className="cr-muted">
			Choose Regular, Maintenance or Both for each alert. Missing destinations are skipped.
		</p>}
		<div className="cr-notices">
			{notifications.map(notice)}
		</div>
		{full && events.some(({key}) => !preferences[key]) && <Paragraph type="warning" role="alert">
			{MAX_PLUGIN_NOTICES} saved plugin notifications. Turn off an event and choose Regular or remove
			unused entries with the CLI before adding another.
		</Paragraph>}
		{[...new Set(events.map(event => event.owner))].map(owner => (
			<div className="cr-provider" key={owner}>
				<h4>{owner}</h4>
				<div className="cr-notices">{events.filter(event => event.owner === owner).map(pluginNotice)}</div>
			</div>
		))}
	</section>;
}
