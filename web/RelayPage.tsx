import {useContext, useEffect, useRef, useState, type ReactElement} from "react";
import {useSearchParams} from "react-router-dom";
import {LinkOutlined, MessageOutlined} from "@ant-design/icons";
import {Alert, Button, Space, Spin, Tabs, Typography} from "antd";
import {BotActions, BotRow, type BotRowProps} from "./Bot.js";
import {ControlContext, PageHeader, PageLayout, useAccount, useInstances} from "@clusterio/web_ui";
import {
	CHECK_CHANNEL_PERMISSION, MANAGE_COMMANDS_PERMISSION, MANAGE_ICONS_PERMISSION, PluginTemplatesRequest,
	PluginTemplateSourcesRequest,
	SERVER_EMOJI_PERMISSION,
} from "../index.js";
import {DirectionButtons} from "./DirectionButtons.js";
import {CommandsTab} from "./Commands.js";
import {Notifications} from "./Notifications.js";
import {EmojiTab} from "./EmojiTab.js";
import {HasRelayDraft} from "./IconRegistry.js";
import {AtlasShareRequest, DEFAULT_PING_MODE, parsePingMode} from "../lib/pings.js";
import {useImageExport} from "./ImageExport.js";
import {
	DEFAULT_ROW_NAME, TO_DISCORD, TO_GAME, GAME_PREFIX, INVITE, keyOf, messageSetting, PING_COORDINATES, PING_MAPS,
	reviewLabel, SEPARATE_MAINTENANCE, TEMPLATE, TOKEN,
} from "../lib/settings.js";
import {mapTemplates, TEMPLATES, templateKind} from "../lib/templates.js";
import {PLUGIN_TEMPLATES, storedTemplates} from "../lib/pluginTemplates.js";
import {isDiscordId} from "../lib/channels.js";
import {useLookup} from "./SelectById.js";
import {ALL_SERVERS, LookupContext, type Lookups} from "./DiscordLookupContext.js";
import {useChannelRouting, type Row} from "./useChannelRouting.js";
import {useTemplateStatus, type TemplateRouting} from "./useTemplateStatus.js";
import {Channels} from "./Channels.js";
import {SettingsReview} from "./SettingsReview.js";
import {useDiscord} from "./useDiscord.js";
import {useDashboardSounds} from "./useDashboardSounds.js";
import {InviteField} from "./InviteInput.js";
import {GamePrefixField} from "./GamePrefixField.js";
import {TemplateField} from "./TemplateInput.js";
import type {PreviewProps} from "./TestDialog.js";
import {useRelaySettings, type RelaySettings} from "./useRelaySettings.js";

const {Paragraph} = Typography;

const DEFAULT_ROW: Row = {key: "default", owner: null, name: DEFAULT_ROW_NAME};

export type Tab = "settings" | "templates" | "emojis" | "commands";

/** The tabs that are saved together. The others save each change by itself. */
const SHARED_DRAFT: ReadonlySet<Tab> = new Set<Tab>(["settings", "templates"]);

function StickyHeader({children}: {children: ReactElement}) {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const header = ref.current!;
		const page = header.parentElement!;
		// Keep keyboard focus below the navigation and settings header.
		const observer = new ResizeObserver(() => {
			page.style.setProperty("--cr-settings-height", `${header.offsetHeight}px`);
		});
		observer.observe(header);
		return () => {
			observer.disconnect();
			page.style.removeProperty("--cr-settings-height");
		};
	}, []);
	return <div className="cr-settings-header" ref={ref}>{children}</div>;
}

function RelayHeader({tab, editing, mayWrite, controls, onEditToken, sounds}: {
	tab: Tab; editing: boolean; mayWrite: boolean;
} & React.ComponentProps<typeof BotActions>) {
	// Templates belong to the controller. Settings also has instance channels.
	const readOnly = editing && !(tab === "settings" ? mayWrite : controls?.mayWrite);
	const header = <PageHeader title="Chat Relay" extra={<Space wrap>
		{readOnly && <span className="cr-muted">Read only</span>}
		<BotActions controls={controls} onEditToken={onEditToken} sounds={sounds} />
	</Space>} />;
	return editing ? <StickyHeader>{header}</StickyHeader> : header;
}

type PluginOffers = Pick<PreviewProps, "events" | "variables">;

function usePluginNotices(read: boolean) {
	const control = useContext(ControlContext);
	const [{events, variables}, setOffers] = useState<PluginOffers>({events: [], variables: []});
	const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		if (!read) { return; }
		let generation = 0;
		const refresh = async () => {
			generation += 1;
			const request = generation;
			try {
				const result = await control.send(new PluginTemplateSourcesRequest())
					.catch(() => control.send(new PluginTemplatesRequest()));
				if (request === generation) { setOffers(result); setState("ready"); }
			} catch {
				if (request === generation) { setState("failed"); }
			}
		};
		void refresh();
		window.addEventListener("focus", refresh);
		control.connector.on("connect", refresh);
		control.connector.on("resume", refresh);
		return () => {
			generation += 1;
			window.removeEventListener("focus", refresh);
			control.connector.off("connect", refresh);
			control.connector.off("resume", refresh);
		};
	}, [control, read, attempt]);
	function retry() {
		setState("loading");
		setAttempt(n => n + 1);
	}
	return {events, variables, state, retry};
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
function useTabNavigation(lookups: Lookups, canEdit: boolean, canRead: boolean, botName?: string | null) {
	const [params, navigate] = useSearchParams();
	const account = useAccount();
	const {pluginInfos} = useContext(ControlContext);
	const active = params.get("tab");
	// Graphics was the library's original name. Catalogs can be empty while the plugin is enabled.
	const hasLibrary = ["asset_library", "graphics"].some(name => pluginInfos.get(name)?.enabled);
	const tabs: {key: Tab; label: string}[] = [{key: "settings", label: "Settings"}];
	if (canRead) {
		tabs.push({key: "templates", label: "Templates"});
		if (hasLibrary) { tabs.push({key: "emojis", label: "Emojis"}); }
		if (account.hasPermission(MANAGE_COMMANDS_PERMISSION)) {
			tabs.push({key: "commands", label: "Commands"});
		}
	}
	const tab = tabs.find(item => item.key === active)?.key ?? "settings";
	const servers = Boolean(canEdit && hasLibrary && account.hasPermission(MANAGE_ICONS_PERMISSION)
		&& account.hasPermission(SERVER_EMOJI_PERMISSION) && account.hasPermission("core.mod_pack.list"));
	const requested = params.get("server");
	const serverId = servers && requested && isDiscordId(requested) ? requested : undefined;
	const list = useLookup(lookups.servers, servers && tab === "emojis" ? ALL_SERVERS : null);
	const guilds = list?.state === "answered" && list.result.listed ? list.result.servers : [];
	const name = serverId ? guilds.find(s => s.id === serverId)?.name ?? "Discord server" : botName || "Discord app";
	function location(to: string, server?: string) {
		const next = new URLSearchParams(params);
		if (to === "settings") { next.delete("tab"); } else { next.set("tab", to); }
		if (server) { next.set("server", server); } else { next.delete("server"); }
		return next;
	}
	const path = (to: Tab) => `?${location(to)}`;
	const home = {name: "Chat Relay", path: path("settings")};
	const nav = {
		settings: [{name: "Chat Relay"}],
		templates: [home, {name: "Templates"}],
		emojis: [home, {name: "Emojis", path: path("emojis")}, {name}],
		commands: [home, {name: "Commands"}],
	}[tab];
	const setTab = (to: string, event?: string) => {
		const next = location(to, serverId);
		if (event === "") { next.delete("event"); } else if (event) { next.set("event", event); }
		navigate(next);
	};
	return {
		tab, tabs, nav, setTab, event: params.get("event") ?? "",
		// A link hides the panel it was in. Continue at the top of the other one.
		openTab: (to: Tab, event?: string) => {
			setTab(to, event);
			document.getElementById(`cr-tab-${to}`)?.focus();
		},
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
	const sounds = useDashboardSounds();
	const [rotating, setRotating] = useState(false);
	const leaveCommands = useRef<() => Promise<boolean>>();

	// Templates are never started, so they relay nothing.
	const relaying = canReadInstances
		? [...instances.values()]
			.filter(instance => !instance.isTemplate)
			.sort((a, b) => a.name.localeCompare(b.name))
		: [];
	const settings = useRelaySettings(relaying.map(instance => instance.id), canReadController);
	const {text, set} = settings;
	const {events, variables, state, retry} = usePluginNotices(canReadController);

	const instanceRows: Row[] = relaying.map(instance => ({
		key: String(instance.id), owner: instance.id, name: instance.name, unread: settings.unread.has(instance.id),
	}));
	const rows = canReadController ? [DEFAULT_ROW, ...instanceRows] : instanceRows;

	const {channelRows, separate, resetPicks} = useChannelRouting(settings, rows, {
		canReadController, canWriteController, canWriteInstances,
	});
	const {bot, answered, failed, lookups, refresh, tokenStored} = useDiscord(canAskBot, channelRows);
	const {tab, tabs, setTab, openTab, nav, destination, event} = useTabNavigation(lookups,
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

	const atlasShare = useAtlasShare(tab, shown, settings.saving);
	const preview = {
		atlasShare, pingMaps: settings.get(null, PING_MAPS) === true,
		templates: mapTemplates(item => text(null, item.field)),
		events, variables, pluginOverrides: storedTemplates(text(null, PLUGIN_TEMPLATES), true),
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
	// Keep pending checks with the draft across tab changes. Only the review bar follows the active tab.
	const editing = shown && SHARED_DRAFT.has(tab);
	const review = mayWrite && <SettingsReview
		active={editing}
		settings={settings}
		events={events}
		eventsReady={state === "ready"}
		rows={channelRows}
		lookups={lookups}
		bot={bot}
		tab={tab}
		openTab={to => {
			const invalid = [...settings.edits.values()].find(edit => messageSetting(edit.field, edit.value)?.problem);
			openTab(to, to === "templates" && invalid ? templateKind(invalid.field) ?? "" : undefined);
		}}
		onDiscard={discard}
		onTokenStored={() => {
			tokenStored();
			setRotating(false);
		}}
		onAllStored={resetPicks}
	/>;

	const dashboard = (
		<LookupContext.Provider value={lookups}>
			<div className="cr-dashboard">
				<SavedTemplateWarning settings={settings}
					open={field => openTab("templates", templateKind(field) ?? "")} />
				<LookupAccessNotice canAskBot={canAskBot} />
				{showBot && <div className="cr-connections">
					<BotRow {...botProps} active={tab === "settings"} />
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

				{/* Drop the pickers’ last known names when access changes. Drafts live on this page. */}
				<Channels key={String(canAskBot)} rows={channelRows} onRetry={settings.reload}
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
					</section>
					<Notifications settings={settings} separate={separate} canWriteController={canWriteController}
						events={events}
						rows={channelRows} openTemplates={key => openTab("templates", key)} />
				</>}
			</div>
		</LookupContext.Provider>
	);
	const editor = <LookupContext.Provider value={lookups}>
		<Templates active={tab === "templates"} settings={settings} disabled={!canWriteController || settings.saving}
			preview={preview} routing={{rows: channelRows, separate, canAskBot, canReadInstances}}
			bot={bot} state={state} retry={retry} event={event} choose={key => setTab("templates", key)} />
	</LookupContext.Provider>;
	const emojis = <LookupContext.Provider value={lookups}>
		<HasRelayDraft.Provider value={settings.edits.size > 0}>
			<EmojiTab botProps={botProps} canAskBot={canAskBot} destination={destination} />
		</HasRelayDraft.Provider>
	</LookupContext.Provider>;
	const commands = <LookupContext.Provider value={lookups}>
		<CommandsTab leave={leaveCommands} active={tab === "commands"}
			servers={[...instances.values()].filter(instance => !instance.isTemplate)
				.map(({id, name, status}) => ({id, name, running: status === "running"}))} />
	</LookupContext.Provider>;
	const panels = {settings: dashboard, templates: editor, emojis, commands};

	async function changeTab(next: string) {
		if (leaveCommands.current && !await leaveCommands.current()) { return false; }
		setTab(next);
		return true;
	}

	async function editToken(action: "rotate" | "remove") {
		if (tab !== "settings" && !await changeTab("settings")) { return; }
		if (action === "rotate") { setRotating(true); } else { set(null, TOKEN, ""); }
	}

	const page = <PageLayout nav={nav}>
		<RelayHeader tab={tab} editing={editing} mayWrite={mayWrite} controls={shown && showBot ? botProps : undefined}
			onEditToken={editToken} sounds={sounds.toggle} />
		{!settings.loaded && <Spin />}
		{settings.loaded && controllerUnread && <Paragraph type="danger">
			Couldn’t read controller settings.{" "}
			<Button type="link" size="small" className="cr-inline-link" onClick={settings.reload}>Try again</Button>
		</Paragraph>}
		{shown && (canReadController ? <Tabs id="cr" activeKey={tab} onChange={changeTab}
			items={tabs.map(item => ({...item, children: panels[item.key]}))} /> : dashboard)}
		{review}
	</PageLayout>;
	// React capture includes our dialogs rendered in portals, without listening on other Clusterio pages.
	return <div style={{display: "contents"}} {...sounds.handlers}>{page}</div>;
}

function LookupAccessNotice({canAskBot}: {canAskBot: boolean}) {
	if (canAskBot) { return null; }
	return <Alert type="info" showIcon role="status" message={<>
		You need <code>{CHECK_CHANNEL_PERMISSION}</code> to see bot status, choose Discord channels or check invites.
	</>} />;
}

/** The bar covers an edit. A template that was saved like this would otherwise only show on its own tab. */
function SavedTemplateWarning({settings, open}: {settings: RelaySettings, open: (field: string) => void}) {
	const field = [TEMPLATE, ...Object.values(TEMPLATES).map(item => item.field)].find(name => (
		!settings.edits.has(keyOf(null, name)) && messageSetting(name, settings.text(null, name))?.problem
	));
	if (!field) { return null; }
	return <Typography.Text type="warning" role="alert">
		The saved {reviewLabel(field).toLowerCase()} is invalid. Messages use
		the {field === TEMPLATE ? "default" : "shared"} template.{" "}
		<Button type="link" size="small" className="cr-inline-link" onClick={() => open(field)}>Open Templates</Button>
	</Typography.Text>;
}

function useAtlasShare(tab: Tab, shown: boolean, saving: boolean) {
	const active = tab === "templates" && shown && !saving;
	const control = useContext(ControlContext);
	const [configured, setConfigured] = useState<boolean | null>();
	useEffect(() => {
		if (!active) { setConfigured(undefined); return; }
		let current = true;
		control.send(new AtlasShareRequest()).then(
			value => { if (current) { setConfigured(value); } },
			() => { if (current) { setConfigured(null); } },
		);
		return () => { current = false; };
	}, [control, active]);
	return configured;
}

function Templates({active, settings, disabled, preview, event, choose, bot, state, retry, routing}: {
	active: boolean;
	routing: TemplateRouting;
	settings: RelaySettings, disabled: boolean, preview: PreviewProps, bot: BotRowProps["bot"],
	retry: () => void,
	event: string, choose: (key: string) => void, state: ReturnType<typeof usePluginNotices>["state"],
}) {
	const {text, set} = settings;
	const savedPings = settings.savedOf(null, PING_COORDINATES);
	const statuses = useTemplateStatus(settings, preview.events, routing, active, state === "ready");
	return <div className="cr-dashboard">
		<TemplateField active={active} statuses={statuses}
			event={event} choose={choose} bot={bot} settings={settings} state={state} retry={retry}
			value={text(null, TEMPLATE) ?? ""}
			onOverride={(kind, value) => set(null, TEMPLATES[kind].field, value || null)}
			onChange={value => set(null, TEMPLATE, value || null)}
			disabled={disabled}
			onPingChange={value => set(null, PING_COORDINATES,
				value === "coordinates" && savedPings === "map-preview" ? savedPings : value)}
			preview={preview}
		/>
	</div>;
}

function ChatDirection({settings, disabled}: {settings: RelaySettings, disabled: boolean}) {
	const game = settings.get(null, TO_DISCORD) !== false;
	const discord = settings.get(null, TO_GAME) !== false;
	function status() {
		if (game && discord) { return "Two-way chat"; }
		if (game) { return "Factorio to Discord"; }
		if (discord) { return "Discord to Factorio"; }
		return "Chat off";
	}

	const reminder = game || discord ? undefined : "cr-chat-reminder";
	return <div className="cr-chat-direction">
		<div className="cr-chat-summary">
			<h3><MessageOutlined />Player chat</h3>
			<span role="status" aria-describedby={reminder} className="cr-muted">{status()}</span>
		</div>
		<DirectionButtons name="Player chat direction" disabled={disabled} value={[game, discord]}
			left={{label: "Factorio", id: TO_DISCORD, hint: "Send Factorio chat and /shout to Discord"}}
			right={{label: "Discord", id: TO_GAME, hint: "Send Discord messages to Factorio"}}
			onChange={([fromGame, fromDiscord]) => settings.setMany(null, {
				[TO_DISCORD]: fromGame, [TO_GAME]: fromDiscord,
			})} />
		{reminder && <span id={reminder} className="cr-muted">Enabled notifications still go to Discord.</span>}
	</div>;
}
