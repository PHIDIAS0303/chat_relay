import {useContext, useEffect, useState} from "react";
import {BellOutlined, InfoCircleOutlined, LinkOutlined, MessageOutlined} from "@ant-design/icons";
import {Button, Checkbox, Space, Spin, Switch, Tooltip, Typography} from "antd";
import {BotActions, BotRow, type BotRowProps} from "./Bot.js";
import {ControlContext, PageHeader, PageLayout, useAccount, useInstances} from "@clusterio/web_ui";
import {
	CHECK_CHANNEL_PERMISSION, MANAGE_ICONS_PERMISSION, NOTICES, PluginNoticesRequest, type PluginNotice,
} from "../index.js";
import {choices, disabled, MAX_PLUGIN_NOTICES, PLUGIN_NOTIFICATIONS} from "../lib/pluginSettings.js";
import {IconDialog} from "./IconDialog.js";
import {DEFAULT_PING_MODE, parsePingMode} from "../lib/pings.js";
import {useImageExport} from "./ImageExport.js";
import {
	GAME_PREFIX, INVITE, PING_COORDINATES, QUALITY_BADGES, RESEARCH_ICONS, SEPARATE_MAINTENANCE, TEMPLATE, TOKEN,
} from "../lib/settings.js";
import {LookupContext} from "./DiscordLookupContext.js";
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
const iconOptions = [[RESEARCH_ICONS, "Show research icons"], [QUALITY_BADGES, "Show quality badges"]];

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

/**
 * The plugin's own page, and the only place in the dashboard where its settings are entered:
 * the bot token, the default Discord channel and invite with those of every instance under
 * them, and how lines are written. It edits the controller config and each instance's own
 * config, so nothing is stored twice.
 */
export default function RelayPage() {
	const account = useAccount();
	const [instances] = useInstances();
	const [rotating, setRotating] = useState(false);

	// Without the controller config there are no defaults to show, and without the instance
	// configs no instances.
	const canReadController = Boolean(account.hasPermission("core.controller.get_config"));
	const canWriteController = Boolean(account.hasPermission("core.controller.update_config"));
	const canReadInstances = Boolean(account.hasPermission("core.instance.get_config"));
	const canWriteInstances = Boolean(account.hasPermission("core.instance.update_config"));
	const canAskBot = Boolean(account.hasPermission(CHECK_CHANNEL_PERMISSION));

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

	const mayWrite = canWriteController || canWriteInstances;
	const preview = {
		events,
		images, pingMode: parsePingMode(settings.get(null, PING_COORDINATES)) ?? DEFAULT_PING_MODE,
		researchIcons: settings.get(null, RESEARCH_ICONS) !== false,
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
	const showBot = canReadController || canWriteController;
	const manage = showBot && <ManageBot botProps={botProps} instances={relaying}
		qualityBadges={settings.get(null, QUALITY_BADGES) === true}
		read={canAskBot && canReadController} write={Boolean(account.hasPermission(MANAGE_ICONS_PERMISSION))} />;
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

	return <PageLayout nav={[{name: "Chat Relay"}]}>
		<PageHeader
			title="Chat Relay"
			extra={shown ? actions : undefined}
		/>
		{!settings.loaded && <Spin />}
		{settings.loaded && controllerUnread && <Paragraph type="danger">
			Couldn’t read controller settings.{" "}
			<Button type="link" size="small" className="cr-inline-link" onClick={settings.reload}>Try again</Button>
		</Paragraph>}
		{shown && <LookupContext.Provider value={lookups}>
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
					<Notifications settings={settings} separate={separate} canWriteController={canWriteController}
						events={events} preferences={preferences} />
				</>}
			</div>
		</LookupContext.Provider>}
	</PageLayout>;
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
		const choice = (key: "field" | "maintenanceField") => {
			const fields = paired ? [item[key], NOTICES.LEAVE[key]] : [item[key]];
			const checked = get(null, fields[0]) === true;
			const mixed = fields.some(field => (get(null, field) === true) !== checked);
			return {
				checked: !mixed && checked, mixed,
				update: (value: boolean) => setMany(null, Object.fromEntries(fields.map(field => [field, value]))),
			};
		};
		return row({...item, label, description}, choice("field"), choice("maintenanceField"));
	};
	const full = Object.keys(preferences).length >= MAX_PLUGIN_NOTICES;
	const pluginNotice = ({key, label, description}: PluginNotice) => {
		const value = preferences[key] ?? disabled;
		const choice = (option: keyof typeof value) => ({
			checked: value[option],
			update: (checked: boolean) => {
				const next = choices({...preferences, [key]: {...value, [option]: checked}});
				settings.set(null, PLUGIN_NOTIFICATIONS, JSON.stringify(next));
			},
		});
		return row({field: key, label, description}, choice("enabled"), choice("maintenance"),
			full && !preferences[key]);
	};
	function row(item: {field: string; label: string; description: string}, enabled: Choice, route: Choice,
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
			{separate && <Checkbox
				aria-label={`Maintenance Only for ${label}`}
				checked={route.checked}
				indeterminate={route.mixed}
				disabled={!canWriteController || atLimit}
				onChange={event => route.update(event.target.checked)}
			>Maintenance Only</Checkbox>}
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
			Select Maintenance Only to send alerts exclusively to the maintenance channel.
			{" "}If it’s unavailable, the relay skips the alert.
		</p>}
		<div className="cr-notices">
			{notifications.map(notice)}
			{iconOptions.map(([field, label]) => (
				<div className="cr-notice" key={field}>
					<div className="cr-notice-label"><label htmlFor={field}>{label}</label></div>
					<Switch id={field} aria-label={label} checked={get(null, field) === true}
						disabled={!canWriteController} onChange={value => settings.set(null, field, value)} />
				</div>
			))}
		</div>
		{full && events.some(({key}) => !preferences[key]) && <Paragraph type="warning" role="alert">
			{MAX_PLUGIN_NOTICES} saved plugin notifications. Clear both switches on an existing event or remove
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

function ManageBot({botProps, instances, read, write, qualityBadges}: {
	botProps: BotRowProps; instances: {id: number; name: string}[]; read: boolean; write: boolean;
	qualityBadges: boolean;
}) {
	const [open, setOpen] = useState(false);
	const canRead = read && instances.length > 0;
	return <>
		<BotActions {...botProps} onIcons={canRead ? () => setOpen(true) : undefined} />
		{open && canRead && <IconDialog instances={instances} close={() => setOpen(false)} qualityBadges={qualityBadges}
			mayManage={write && botProps.mayWrite && botProps.token === null} />}
	</>;
}
