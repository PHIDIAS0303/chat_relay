import {useState} from "react";
import {BellOutlined, InfoCircleOutlined, LinkOutlined, MessageOutlined} from "@ant-design/icons";
import {Button, Checkbox, Space, Spin, Switch, Tooltip, Typography} from "antd";
import {BotActions, BotRow, type BotRowProps} from "./Bot.js";
import {PageHeader, PageLayout, useAccount, useInstances} from "@clusterio/web_ui";
import {CHECK_CHANNEL_PERMISSION, NOTICES} from "../index.js";
import {GAME_PREFIX, INVITE, SEPARATE_MAINTENANCE, TEMPLATE, TOKEN} from "../lib/settings.js";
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

const notifications = Object.values(NOTICES);

const DEFAULT_ROW: Row = {key: "default", owner: null, name: "Default"};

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

	const instanceRows: Row[] = relaying.map(instance => ({
		key: String(instance.id), owner: instance.id, name: instance.name, unread: settings.unread.has(instance.id),
	}));
	const rows = canReadController ? [DEFAULT_ROW, ...instanceRows] : instanceRows;

	const {channelRows, separate, resetPicks} = useChannelRouting(settings, rows, {
		canReadController, canWriteController, canWriteInstances,
	});
	const {bot, answered, failed, lookups, refresh, tokenStored} = useDiscord(canAskBot, channelRows);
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
		rows: rows.filter(row => !row.unread),
		savedOf: settings.savedOf,
		connected: bot?.state === "connected",
		allowed: canAskBot && canWriteController,
		tokenChanged: typedToken !== null || settings.saving,
	};
	const botProps: BotRowProps = {
		bot, answered, failed, rotating, token: typedToken,
		mayWrite: canWriteController, onToken: token => set(null, TOKEN, token),
		onRotate: setRotating, onRecheck: refresh,
	};
	const showBot = canReadController || canWriteController;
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
							preview={preview}
						/>
					</section>
					<Notifications settings={settings} separate={separate} canWriteController={canWriteController} />
				</>}
			</div>
		</LookupContext.Provider>}
	</PageLayout>;
}

function Notifications({settings, separate, canWriteController}: {
	settings: RelaySettings, separate: boolean, canWriteController: boolean,
}) {
	const {get, set} = settings;
	const notice = ({field, maintenanceField, label, description}: typeof notifications[number]) => (
		<div className="cr-notice" key={field}>
			<div className="cr-notice-label">
				<label htmlFor={field}>{label}</label>
				<Tooltip title={description} trigger={["hover", "focus", "click"]}>
					<button type="button" className="cr-info" aria-label={`About ${label}`}>
						<InfoCircleOutlined />
					</button>
				</Tooltip>
			</div>
			{separate && <Checkbox
				aria-label={`Maintenance Only for ${label}`}
				checked={get(null, maintenanceField) === true}
				disabled={!canWriteController}
				onChange={event => set(null, maintenanceField, event.target.checked)}
			>Maintenance Only</Checkbox>}
			<Switch
				id={field}
				aria-label={label}
				checked={get(null, field) === true}
				disabled={!canWriteController}
				onChange={checked => set(null, field, checked)}
			/>
		</div>
	);

	return <section className="cr-panel">
		<h3><BellOutlined />Notifications</h3>
		{separate && <p className="cr-muted">
			Select Maintenance Only to send alerts exclusively to the maintenance channel.
			{" "}If it’s unavailable, the relay skips the alert.
		</p>}
		<div className="cr-notices">{notifications.map(notice)}</div>
	</section>;
}
