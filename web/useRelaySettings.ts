import {useCallback, useContext, useEffect, useState} from "react";
import * as lib from "@clusterio/lib";
import {ControlContext, notifyErrorHandler} from "@clusterio/web_ui";
import {parseChannelSetting} from "../lib/channels.js";
import {NOTICES} from "../index.js";
import {changedChoices, choices, PLUGIN_NOTIFICATIONS, type Choices} from "../lib/pluginSettings.js";
import {
	DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, DEFAULT_SERVER, INSTANCE_CHANNEL, INSTANCE_MAINTENANCE,
	TOKEN, TO_DISCORD, TO_GAME, SEPARATE_MAINTENANCE, NOTICE_FIELDS, batches, keyOf, valuesOf, withEdit, withoutStored,
	type Edit, type Owner, type Value,
} from "../lib/settings.js";

// A button selects a complete state even when only one underlying setting changes.
const routingFields = [SEPARATE_MAINTENANCE, PLUGIN_NOTIFICATIONS, ...NOTICE_FIELDS];
const routePairs = Object.values(NOTICES).map(({maintenanceField, bothField}) => [maintenanceField, bothField]);

const fieldsOf = (notice: typeof NOTICES[keyof typeof NOTICES]) => [
	notice.field, notice.maintenanceField, notice.bothField,
];
const groups = [
	[TO_DISCORD, TO_GAME],
	[...fieldsOf(NOTICES.JOIN), ...fieldsOf(NOTICES.LEAVE)],
	...Object.values(NOTICES).filter(n => n !== NOTICES.JOIN && n !== NOTICES.LEAVE).map(fieldsOf),
];

function affectedFields(changed: (field: string) => boolean) {
	return groups.filter(group => group.some(changed)).flat();
}

// Re-read only the scopes used by enabled alerts in the confirmation. Maintenance also
// depends on the regular channel's server, or the saved server when regular is empty.
function reviewScopes(changed: (field: string) => boolean, get: RelaySettings["get"], plugins?: Choices) {
	const separate = get(null, SEPARATE_MAINTENANCE) === true;
	const scopes = new Map<"host" | "instance", boolean>();
	function include(scope: "host" | "instance", maintenance: boolean) {
		scopes.set(scope, scopes.get(scope) === true || (separate && maintenance));
	}
	for (const item of Object.values(NOTICES)) {
		if (fieldsOf(item).some(changed) && get(null, item.field)) {
			include(item === NOTICES.HOST ? "host" : "instance", get(null, item.maintenanceField) === true);
		}
	}
	for (const option of Object.values(plugins ?? {})) {
		if (option.enabled) { include("instance", option.maintenance); }
	}
	return scopes;
}

/** What a save is told by the page that asks for it. */
export interface SaveOptions {
	/** Whether an edit holds a value that cannot be used. Nothing is stored while one does. */
	isRefused: (edit: Edit) => Promise<boolean>;
	/** The token was stored. It is not kept here: the controller tries it and says how that went. */
	onTokenStored: () => void;
	/** Every edit there was when the save began is stored. */
	onAllStored: () => void;
}

export interface RelaySettings {
	/** False until the configs were asked for and every one was read or refused. */
	readonly loaded: boolean;
	/** The configs that could not be read: `null` for the controller's, the ID for an instance's. */
	readonly unread: ReadonlySet<Owner>;
	/** Read every config again. */
	reload: () => void;
	readonly edits: ReadonlyMap<string, Edit>;
	readonly saving: boolean;
	/** The value the page shows: the edit when there is one, the stored value otherwise. */
	get: (owner: Owner, field: string) => Value;
	text: (owner: Owner, field: string) => string | null;
	savedOf: (owner: Owner, field: string) => Value;
	set: (owner: Owner, field: string, value: Value) => void;
	setMany: (owner: Owner, fields: Record<string, Value>) => void;
	/** Drop every edit. */
	discard: () => void;
	save: (options: SaveOptions) => Promise<void>;
}

/**
 * The settings of the Chat Relay page: the controller config when `readController`, and the
 * config of each of `instanceIds`. They are read once, and again when the instances change.
 * A config that cannot be read is named in `unread` and leaves the others as they are.
 */
export function useRelaySettings(instanceIds: readonly number[], readController: boolean): RelaySettings {
	const control = useContext(ControlContext);
	const [saved, setSaved] = useState<ReadonlyMap<string, Value> | null>(null);
	const [unread, setUnread] = useState<ReadonlySet<Owner>>(new Set());
	const [edits, setEdits] = useState<ReadonlyMap<string, Edit>>(new Map());
	const [noticeBase, setNoticeBase] = useState<Value>(null);
	const [routeBase, setRouteBase] = useState(new Map<string, Value>());
	const changed = (field: string) => edits.has(keyOf(null, field));
	const pending = affectedFields(changed);
	const [modeBase, setModeBase] = useState<Value>(null);
	const routingEdited = routingFields.some(changed);
	const [saving, setSaving] = useState(false);
	const [asked, setAsked] = useState(0);
	const ids = instanceIds.join(",");

	useEffect(() => {
		let current = true;
		const owners: Owner[] = [...readController ? [null] : [], ...ids === "" ? [] : ids.split(",").map(Number)];

		const read = async (owner: Owner) => {
			try {
				const config = owner === null
					? await control.send(new lib.ControllerConfigGetRequest())
					: await control.send(new lib.InstanceConfigGetRequest(owner));
				return {owner, values: valuesOf(owner, config), error: null};
			} catch (err) {
				return {owner, values: null, error: err instanceof Error ? err : new Error(String(err))};
			}
		};

		Promise.all(owners.map(read)).then((configs) => {
			if (!current) { return; }

			const values = new Map<string, Value>();
			const failed = new Set<Owner>();
			let firstError: Error | null = null;
			for (const config of configs) {
				if (config.values === null) {
					failed.add(config.owner);
					firstError ??= config.error;
				} else {
					for (const [key, value] of config.values) { values.set(key, value); }
				}
			}

			setSaved(values);
			setUnread(failed);

			// One notice for however many configs it was: each row says so for itself.
			if (firstError) { notifyErrorHandler("Error reading the Chat Relay settings")(firstError); }
		});

		return () => { current = false; };
	}, [control, ids, readController, asked]);

	const savedOf = (owner: Owner, field: string): Value => {
		const key = keyOf(owner, field);
		// A changed instance list reloads controller settings too. Preserve the reviewed event delta.
		if (field === SEPARATE_MAINTENANCE && routingEdited) { return modeBase; }
		if (field === PLUGIN_NOTIFICATIONS && edits.has(key)) { return noticeBase; }
		if (owner === null && pending.includes(field)) { return routeBase.get(field) ?? null; }
		return saved?.get(key) ?? null;
	};
	const get = (owner: Owner, field: string): Value => {
		const edit = edits.get(keyOf(owner, field));
		return edit ? edit.value : savedOf(owner, field);
	};
	const setMany = (owner: Owner, fields: Record<string, Value>) => {
		if (routingFields.some(field => field in fields)) { setModeBase(savedOf(null, SEPARATE_MAINTENANCE)); }
		if (PLUGIN_NOTIFICATIONS in fields) { setNoticeBase(savedOf(null, PLUGIN_NOTIFICATIONS)); }
		const routes = affectedFields(field => field in fields);
		if (routes.length) {
			const base = new Map(routeBase);
			for (const field of routes) { base.set(field, savedOf(null, field)); }
			setRouteBase(base);
		}
		setEdits(before => Object.entries(fields).reduce(
			(next, [field, value]) => withEdit(next, savedOf(owner, field), {owner, field, value}), before,
		));
	};

	async function checkChannels(latest: Map<string, Value>, plugins?: Choices) {
		const scopes = reviewScopes(changed, get, plugins);
		const verify = (owner: Owner, field: string, values = latest) => {
			if (values.get(keyOf(owner, field)) !== savedOf(owner, field)) {
				throw new Error("Notification channels changed. Reload the dashboard and review again.");
			}
		};
		const checkDefault = (maintenance: boolean) => {
			verify(null, DEFAULT_CHANNEL);
			if (maintenance && parseChannelSetting(get(null, DEFAULT_CHANNEL)).kind === "unset") {
				verify(null, DEFAULT_SERVER);
			}
		};
		if (scopes.has("host")) {
			checkDefault(Boolean(scopes.get("host")));
			if (scopes.get("host")) { verify(null, DEFAULT_MAINTENANCE); }
		}
		if (!scopes.has("instance")) { return; }
		const maintenance = Boolean(scopes.get("instance"));
		if (!instanceIds.length) { checkDefault(maintenance); }
		if (maintenance && !instanceIds.length) { verify(null, DEFAULT_MAINTENANCE); }
		await Promise.all(instanceIds.map(async id => {
			const current = new Map(valuesOf(id, await control.send(new lib.InstanceConfigGetRequest(id))));
			verify(id, INSTANCE_CHANNEL, current);
			const regular = parseChannelSetting(get(id, INSTANCE_CHANNEL));
			if (regular.kind === "unset") { checkDefault(maintenance); }
			if (!maintenance || regular.kind === "off") { return; }
			verify(id, INSTANCE_MAINTENANCE, current);
			if (parseChannelSetting(get(id, INSTANCE_MAINTENANCE)).kind === "unset") {
				verify(null, DEFAULT_MAINTENANCE);
			}
		}));
	}

	/**
	 * Store every value that was changed. Nothing is stored while one of them cannot be used.
	 * A value that fails to store keeps its edit, with every one after it.
	 */
	async function save({isRefused, onTokenStored, onAllStored}: SaveOptions) {
		setSaving(true);
		// What this save stored. The page can be typed in while it runs, so only these are
		// taken out of the edits afterwards, and nothing that was typed in the meantime.
		const stored = new Map<string, Value>();
		const done = new Map<string, Edit>();

		try {
			const refused = await Promise.all([...edits.values()].map(isRefused));
			if (refused.some(Boolean)) { return; }

			const writes = batches(edits.values());
			const noticeDraft = writes.get(null)?.[PLUGIN_NOTIFICATIONS];
			const patch = noticeDraft ? changedChoices(noticeBase, noticeDraft) : undefined;
			let mergedNotices: string | undefined;
			const fresh = routingEdited || pending.length
				? await control.send(new lib.ControllerConfigGetRequest()) : {};
			const latestRoutes = new Map(valuesOf(null, fresh));
			if (routingEdited && latestRoutes.get(keyOf(null, SEPARATE_MAINTENANCE)) !== modeBase) {
				throw new Error("Notification routing mode changed. Reload the dashboard and review again.");
			}
			const destinations: Record<string, string> = {};
			for (const field of pending) {
				if (latestRoutes.get(keyOf(null, field)) !== savedOf(null, field)) {
					throw new Error("Chat or notification settings changed. Reload the dashboard and review again.");
				}
			}
			// Guard the whole choice, but only send the reviewed changes and their paired routing bits.
			for (const field of routePairs.filter(pair => pair.some(changed)).flat()) {
				destinations[field] = String(get(null, field) === true);
			}
			if (patch) {
				const latest = choices(fresh[PLUGIN_NOTIFICATIONS]);
				const concurrent = changedChoices(noticeBase, latest);
				if (Object.keys(patch).some(key => key in concurrent)) {
					throw new Error("Plugin notification settings changed. Reload the dashboard and review again.");
				}
				mergedNotices = JSON.stringify(choices({...latest, ...patch}));
			}
			await checkChannels(latestRoutes, patch);
			for (const [owner, fields] of writes) {
				if (owner === null) {
					const update = {...fields, ...destinations, ...patch && {[PLUGIN_NOTIFICATIONS]: patch}};
					await control.send(new lib.ControllerConfigSetRequest(update));
				} else {
					await control.send(new lib.InstanceConfigSetRequest(owner, fields));
				}

				for (const [field, value] of Object.entries(fields)) {
					const key = keyOf(owner, field);
					const edit = edits.get(key)!;
					done.set(key, edit);
					if (field === TOKEN) {
						onTokenStored();
					} else if (field === PLUGIN_NOTIFICATIONS && mergedNotices) {
						stored.set(key, mergedNotices);
					} else {
						stored.set(key, typeof edit.value === "boolean" ? edit.value : value || null);
					}
				}
			}
		} catch (err) {
			const error = err instanceof Error ? err : new Error(String(err));
			notifyErrorHandler("Error saving the Chat Relay settings")(error);
		} finally {
			setSaved(before => new Map([...before ?? [], ...stored]));
			setEdits(before => withoutStored(before, done));
			if (done.size === edits.size) { onAllStored(); }
			setSaving(false);
		}
	}

	return {
		loaded: saved !== null,
		unread,
		reload: useCallback(() => setAsked(count => count + 1), []),
		edits,
		saving,
		get,
		text: (owner, field) => {
			const value = get(owner, field);
			return typeof value === "string" ? value : null;
		},
		savedOf,
		set: (owner, field, value) => setMany(owner, {[field]: value}),
		setMany,
		discard: () => setEdits(new Map()),
		save,
	};
}
