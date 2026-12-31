import {useLayoutEffect, useRef, useSyncExternalStore} from "react";
import {ValidationError} from "@clusterio/lib";
import {Button} from "antd";
import {PLUGIN_TEMPLATES, storedTemplates} from "../lib/pluginTemplates.js";
import {templateForField} from "../lib/templates.js";
import {validateTemplate} from "../lib/messages.js";
import {
	changedChoices, choices, describeChoice, describeDelivery, disabled, initialChoices,
	PLUGIN_NOTIFICATIONS, withDefaults,
} from "../lib/pluginSettings.js";
import {NOTICES, type BotStatus, type PluginTemplateNotice} from "../index.js";
import {parseChannelSetting} from "../lib/channels.js";
import {parseInviteSetting} from "../lib/invites.js";
import {saveable} from "../lib/lookups.js";
import {
	DEFAULT_SERVER, DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, INVITE, SEPARATE_MAINTENANCE,
	PING_COORDINATES, PING_MAPS, TEMPLATE, TOKEN,
	describeOverride, describeValue, isChannelField, keyOf, messageSetting, reviewLabel,
	type Edit, type Owner, type Value,
} from "../lib/settings.js";
import {NoticeDelivery, type Delivery} from "./NoticeDelivery.js";
import {noticeTargets} from "./useNoticeRoutes.js";
import {noticeChoice} from "./noticeChoices.js";
import {ChangeReview, type Change} from "./ChangeReview.js";
import {ALL_SERVERS, type Lookups} from "./DiscordLookupContext.js";
import type {ChannelRow} from "./useChannelRouting.js";
import type {RelaySettings, SaveOptions} from "./useRelaySettings.js";
import type {Tab} from "./RelayPage.js";

/** The channel or invite an edit holds, with the cache that knows about it. */
function lookupOf({field, value}: Edit, lookups: Lookups) {
	if (isChannelField(field)) {
		const setting = parseChannelSetting(value);
		const key = setting.kind === "channel" ? setting.id : null;
		return {invalid: setting.kind === "invalid", cache: lookups.channels, key};
	}
	if (field === INVITE) {
		const setting = parseInviteSetting(value);
		const key = setting.kind === "invite" ? setting.code : null;
		return {invalid: setting.kind === "invalid", cache: lookups.invites, key};
	}
	return null;
}

/** An edit that is known not to work: it is not a channel or invite, or Discord refused it. */
function isRefused(lookup: ReturnType<typeof lookupOf>): boolean {
	if (!lookup) { return false; }
	return lookup.invalid || (lookup.key !== null && saveable(lookup.cache.get(lookup.key)) === "no");
}

/** The tab that a controller or instance setting is edited on. */
function tabOf(field: string): Tab {
	const own = field === TEMPLATE || field === PING_COORDINATES || field === PING_MAPS || field === PLUGIN_TEMPLATES;
	return own || templateForField(field) ? "templates" : "settings";
}

const TAB_NAMES: Record<Tab, string> = {
	settings: "Settings", templates: "Templates", emojis: "Emojis", commands: "Commands",
};

function reviewValue(field: string, value: Value, {channels, servers}: Lookups) {
	if (field === DEFAULT_SERVER && value) {
		const list = servers.get(ALL_SERVERS);
		if (list?.state === "answered" && list.result.listed) {
			return list.result.servers.find(server => server.id === value)?.name ?? String(value);
		}
	}
	if (isChannelField(field) && value) {
		const lookup = channels.get(String(value));
		const place = lookup?.state === "answered" && lookup.result.place;
		if (place) { return `${place.guildName} / #${place.channelName}`; }
	}
	return describeValue(field, value);
}

interface SettingsReviewProps extends Pick<SaveOptions, "onTokenStored" | "onAllStored"> {
	active: boolean;
	settings: RelaySettings;
	events: PluginTemplateNotice[];
	eventsReady: boolean;
	rows: readonly ChannelRow[];
	lookups: Lookups;
	bot: BotStatus | null;
	tab: Tab;
	openTab: (tab: Tab) => void;
	onDiscard: () => void;
}

const rowName = (rows: readonly ChannelRow[], owner: Owner) => (
	rows.find(item => item.owner === owner)?.name ?? String(owner)
);

/** Only display-safe values reach the reusable review dialog. */
function reviewChange({owner, field, value}: Edit, {settings, rows, lookups, bot}: SettingsReviewProps): Change {
	const name = owner !== null || isChannelField(field) ? rowName(rows, owner) : "Controller";
	const duplicate = owner !== null && rows.some(row => row.owner !== owner && row.name === name);
	const group = duplicate ? `${name} (#${owner})` : name;
	const change = {key: keyOf(owner, field), group, instanceId: owner ?? undefined, label: reviewLabel(field)};
	if (field === TOKEN) {
		return {
			...change,
			before: bot?.state === "no_token" ? "Empty" : "Hidden",
			after: value ? "Set new token" : "Remove and disconnect",
		};
	}
	const previous = settings.savedOf(owner, field);
	const before = reviewValue(field, previous, lookups);
	let after = reviewValue(field, value, lookups);
	if (field === INVITE && previous && value) { after = "Replace invite"; }
	if (field === TEMPLATE) { after = validateTemplate(value).effective; }
	return {...change, before, after};
}

/** Keep the built-in effects of a mode change on the switch row, without repeating direct edits. */
function modeChange(edit: Edit, props: SettingsReviewProps, separate: boolean) {
	const {get, edits} = props.settings;
	const moved = Object.values(NOTICES).filter(({field, maintenanceField, bothField}) => (
		get(null, field) && get(null, maintenanceField)
		&& ![field, maintenanceField, bothField].some(key => edits.has(keyOf(null, key)))
	));
	const notes: string[] = [];
	function describe(items: typeof moved, destination: string) {
		if (!items.length) { return; }
		const names = items.map(item => item.label).join(", ");
		notes.push(`Routes ${names} to ${destination}.`);
	}
	if (separate) {
		describe(moved.filter(item => !get(null, item.bothField)), "maintenance only");
		describe(moved.filter(item => get(null, item.bothField)), "both channels");
	} else {
		describe(moved, "regular chat");
	}
	if (!props.eventsReady) { notes.push("Plugin list unavailable. Only saved plugin routes are shown."); }
	return {
		...reviewChange(edit, props), detail: notes.join(" "),
		delivery: moved.map(item => ({
			host: item === NOTICES.HOST,
			choice: {enabled: true, maintenance: true, both: get(null, item.bothField) === true},
		})),
	};
}

/** Recheck pending Discord answers on confirmation before writing any settings. */
export function SettingsReview(props: SettingsReviewProps) {
	const {settings, rows, lookups, tab, openTab, onTokenStored, onAllStored, onDiscard} = props;
	useSyncExternalStore(lookups.channels.subscribe, lookups.channels.getVersion);
	useSyncExternalStore(lookups.invites.subscribe, lookups.invites.getVersion);
	// Cancel a pending check on an access change. Leaving the page alone does not undo confirmation.
	const cancelChecks = useRef<() => void>();
	useLayoutEffect(() => { cancelChecks.current?.(); }, [lookups]);
	if (!props.active) { return null; }

	const edits = [...settings.edits.values()];
	const incomplete = rows.filter(row => row.cells.selection.assignment === "incomplete");
	const refused = edits.filter(edit => isRefused(lookupOf(edit, lookups)));
	const problems: {tab: Tab, text: string}[] = [];
	if (incomplete.length) { problems.push({tab: "settings", text: `Choose a channel (${incomplete.length})`}); }
	if (settings.edits.has(keyOf(null, DEFAULT_CHANNEL)) && !settings.get(null, DEFAULT_CHANNEL)
		&& settings.get(null, DEFAULT_MAINTENANCE) && !settings.get(null, DEFAULT_SERVER)) {
		problems.push({
			tab: "settings", text: "Select a default server to keep maintenance routing, or clear the row.",
		});
	}
	if (refused.length) { problems.push({tab: "settings", text: `Invalid settings (${refused.length})`}); }
	for (const {field, value} of edits) {
		if (messageSetting(field, value)?.problem) {
			problems.push({tab: tabOf(field), text: `Invalid ${reviewLabel(field).toLowerCase()}`});
		}
	}
	// Start with what can be corrected here. The link is for when only the other tab has a problem.
	const problem = problems.find(item => item.tab === tab) ?? problems[0];
	const edited = (["settings", "templates"] as const).filter(item => edits.some(edit => tabOf(edit.field) === item));
	const elsewhere = edited.some(item => item !== tab);

	const save = async () => {
		if (problem) { return; }
		const cancelled = new Promise<null>(resolve => { cancelChecks.current = () => resolve(null); });
		await settings.save({
			isRefused: async edit => {
				const lookup = lookupOf(edit, lookups);
				if (lookup?.key) {
					const answer = await Promise.race([lookup.cache.settled(lookup.key), cancelled]);
					if (answer === null) {
						throw new ValidationError(
							"Discord lookup access changed. Nothing was saved. Review your edits again.",
						);
					}
				}
				return isRefused(lookup);
			},
			nameOf: owner => rowName(rows, owner),
			onTokenStored,
			onAllStored,
		});
		cancelChecks.current = undefined;
	};

	const targets = edits.length ? noticeTargets(rows, lookups.channels) : [];
	const separate = settings.get(null, SEPARATE_MAINTENANCE) === true;
	const changes = edits.flatMap<Change & {delivery?: Delivery | Delivery[]}>(edit => {
		const notice = Object.values(NOTICES).find(item => (
			item.field === edit.field || item.maintenanceField === edit.field || item.bothField === edit.field
		));
		if (notice) {
			const {field, maintenanceField, bothField} = notice;
			const changed = (key: string) => settings.edits.has(keyOf(null, key));
			if (edit.field === bothField && changed(maintenanceField)) { return []; }
			const delivery = {
				host: notice === NOTICES.HOST,
				choice: noticeChoice(settings.get, notice),
			};
			if (edit.field === field) {
				const routeChanged = changed(maintenanceField) || changed(bothField);
				return [{...reviewChange(edit, props), delivery: routeChanged ? undefined : delivery}];
			}
			const destination = (get: RelaySettings["get"]) => {
				if (!get(null, maintenanceField)) { return "Regular"; }
				const mode = get(null, bothField) ? "Both" : "Maintenance";
				return get(null, SEPARATE_MAINTENANCE) ? mode : `Regular (${mode} saved)`;
			};
			return [{
				key: maintenanceField, group: "Controller", label: reviewLabel(maintenanceField),
				before: destination(settings.savedOf), after: destination(settings.get), delivery,
			}];
		}
		if (edit.field === PLUGIN_TEMPLATES) {
			const before = storedTemplates(settings.savedOf(null, edit.field));
			const after = storedTemplates(edit.value, true);
			return [...new Set([...Object.keys(before), ...Object.keys(after)])]
				.filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
				.map(key => ({
					key: `template.${key}`, group: "Plugin templates", label: key,
					before: describeOverride(before[key]?.override), after: describeOverride(after[key]?.override),
					detail: before[key] && after[key] && before[key].schema !== after[key].schema
						? "Use this template with the plugin’s updated fields." : undefined,
				}));
		}
		const saved = choices(settings.savedOf(null, PLUGIN_NOTIFICATIONS));
		const defaults = initialChoices(props.events);
		const wasSeparate = settings.savedOf(null, SEPARATE_MAINTENANCE) === true;
		const before = (key: string) => (saved[key]
			? describeChoice(saved[key], wasSeparate) : describeDelivery(key, saved, defaults, wasSeparate));
		if (edit.field === SEPARATE_MAINTENANCE) {
			// The switch alone can start, stop or move an event that nobody edited.
			const draft = choices(settings.get(null, PLUGIN_NOTIFICATIONS));
			const listed = changedChoices(saved, draft);
			const was = (key: string) => describeDelivery(key, saved, defaults, wasSeparate);
			const now = (key: string) => describeDelivery(key, draft, defaults, separate);
			// Even without plugin metadata, an explicit maintenance choice can move to regular chat.
			const keys = props.eventsReady ? props.events.map(event => event.key) : Object.keys(saved);
			const moved = keys.filter(key => !listed[key] && was(key) !== now(key));
			return [modeChange(edit, props, separate), ...moved.map(key => ({
				key, group: "Plugin notifications", label: key, before: was(key), after: now(key),
				delivery: {choice: withDefaults(draft, defaults, separate)[key] ?? disabled},
			}))];
		}
		if (edit.field !== PLUGIN_NOTIFICATIONS) { return [reviewChange(edit, props)]; }
		return Object.entries(changedChoices(saved, edit.value)).map(([key, value]) => ({
			key, group: "Plugin notifications", label: key,
			before: before(key),
			after: describeChoice(value, separate),
			delivery: {choice: value},
		}));
	});
	return <ChangeReview
		changes={changes}
		footerNote={<NoticeDelivery targets={targets} separate={separate}
			deliveries={changes.flatMap(change => change.delivery ?? [])} />}
		problem={problem?.text}
		problemLink={problem && problem.tab !== tab && <Button type="link" size="small" className="cr-inline-link"
			onClick={() => openTab(problem.tab)}>Open {TAB_NAMES[problem.tab]}</Button>}
		where={elsewhere ? edited.map(item => TAB_NAMES[item]).join(" and ") : undefined}
		saving={settings.saving}
		notice={settings.saveNotice}
		onDismiss={settings.dismissNotice}
		onDiscard={onDiscard}
		onSave={save}
	/>;
}
