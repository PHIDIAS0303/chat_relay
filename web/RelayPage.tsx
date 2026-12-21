import {useState} from "react";
import {useSearchParams} from "react-router-dom";
import {BellOutlined, InfoCircleOutlined, LinkOutlined, MessageOutlined} from "@ant-design/icons";
import {Button, Checkbox, Space, Spin, Switch, Tabs, Tooltip, Typography} from "antd";
import {BotActions, BotRow, type BotRowProps} from "./Bot.js";
import {PageHeader, PageLayout, useAccount, useInstances} from "@clusterio/web_ui";
import {CHECK_CHANNEL_PERMISSION, MANAGE_ICONS_PERMISSION, NOTICES, SERVER_EMOJI_PERMISSION} from "../index.js";
import {EmojiTab} from "./EmojiTab.js";
import {DEFAULT_PING_MODE, parsePingMode} from "../lib/pings.js";
import {useImageExport} from "./ImageExport.js";
import {
	GAME_PREFIX, INVITE, PING_COORDINATES, SEPARATE_MAINTENANCE, TEMPLATE, TOKEN,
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

	const instanceRows: Row[] = relaying.map(instance => ({
		key: String(instance.id), owner: instance.id, name: instance.name, unread: settings.unread.has(instance.id),
	}));
	const rows = canReadController ? [DEFAULT_ROW, ...instanceRows] : instanceRows;

	const {channelRows, separate, resetPicks} = useChannelRouting(settings, rows, {
		canReadController, canWriteController, canWriteInstances,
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
							onChange={value => set(null, TEMPLATE, value === "" ? null : value)}
							disabled={!canWriteController}
							onPingChange={value => set(null, PING_COORDINATES, value)}
							preview={preview}
						/>
					</section>
					<Notifications settings={settings} separate={separate} canWriteController={canWriteController} />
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

function Notifications({settings, separate, canWriteController}: {
	settings: RelaySettings, separate: boolean, canWriteController: boolean,
}) {
	const {get, setMany} = settings;
	const notice = (item: typeof notifications[number]) => {
		const paired = item === NOTICES.JOIN;
		const label = paired ? "Player joins and leaves" : item.label;
		const description = paired ? "Post arrivals and departures with the online count. Mixed settings stay " +
			"unchanged until you select a shared value." : item.description;
		const choice = (key: "field" | "maintenanceField") => {
			const fields = paired ? [item[key], NOTICES.LEAVE[key]] : [item[key]];
			const checked = get(null, fields[0]) === true;
			const mixed = fields.some(field => (get(null, field) === true) !== checked);
			return {
				checked: !mixed && checked, mixed,
				update: (value: boolean) => setMany(null, Object.fromEntries(fields.map(field => [field, value]))),
			};
		};
		const enabled = choice("field");
		const route = choice("maintenanceField");
		return <div className="cr-notice" key={item.field}>
			<div className="cr-notice-label">
				<label htmlFor={item.field}>{label}</label>
				<Tooltip title={description} trigger={["hover", "focus", "click"]}>
					<button type="button" className="cr-info" aria-label={`About ${label}`}>
						<InfoCircleOutlined />
					</button>
				</Tooltip>
			</div>
			{separate && <Checkbox
				aria-label={`Maintenance Only for ${label}`}
				checked={route.checked}
				indeterminate={route.mixed}
				disabled={!canWriteController}
				onChange={event => route.update(event.target.checked)}
			>Maintenance Only</Checkbox>}
			{enabled.mixed ? <Checkbox id={item.field} aria-label={label} indeterminate
				disabled={!canWriteController} onChange={event => enabled.update(event.target.checked)}>
				Mixed
			</Checkbox> : <Switch
				id={item.field}
				aria-label={label}
				checked={enabled.checked}
				disabled={!canWriteController}
				onChange={enabled.update}
			/>}
		</div>;
	};

	return <section className="cr-panel">
		<h3><BellOutlined />Notifications</h3>
		{separate && <p className="cr-muted">
			Select Maintenance Only to send alerts exclusively to the maintenance channel.
			{" "}If it’s unavailable, the relay skips the alert.
		</p>}
		<div className="cr-notices">
			{notifications.map(notice)}
		</div>
	</section>;
}
