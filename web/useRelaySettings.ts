import {useCallback, useContext, useEffect, useState, type ContextType} from "react";
import * as lib from "@clusterio/lib";
import {ControlContext, notifyErrorHandler} from "@clusterio/web_ui";
import {PLUGIN_TEMPLATES} from "../lib/pluginTemplates.js";
import {changedChoices, PLUGIN_NOTIFICATIONS, type Choices} from "../lib/pluginSettings.js";
import {
	TOKEN, batches, keyOf, valuesOf, withEdit, withoutStored,
	type Edit, type Owner, type Value,
} from "../lib/settings.js";
import {
	templateRequest, affectedFields, controllerUpdate, mergeNotices,
	reviewedSettings, reviewScopes, verifyDefaultChannels,
	verifyInstanceChannels, verifyReviewed,
} from "../lib/settingsSave.js";

/** What a save is told by the page that asks for it. */
export interface SaveOptions {
	/** Whether an edit holds a value that cannot be used. Nothing is stored while one does. */
	isRefused: (edit: Edit) => Promise<boolean>;
	/** What the page calls the row of an owner. A refusal names the channel that changed with it. */
	nameOf: (owner: Owner) => string;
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

const readConfig = (control: ContextType<typeof ControlContext>, owner: Owner): Promise<unknown> => (
	owner === null
		? control.send(new lib.ControllerConfigGetRequest()) : control.send(new lib.InstanceConfigGetRequest(owner))
);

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
	const [base, setBase] = useState<ReadonlyMap<string, Value>>(new Map());
	const reviewed = reviewedSettings({saved, edits, base});
	const {savedOf, get} = reviewed;
	const [saving, setSaving] = useState(false);
	const [asked, setAsked] = useState(0);
	const ids = instanceIds.join(",");

	useEffect(() => {
		let current = true;
		const owners: Owner[] = [...readController ? [null] : [], ...ids === "" ? [] : ids.split(",").map(Number)];

		const read = async (owner: Owner) => {
			try {
				return {owner, values: valuesOf(owner, await readConfig(control, owner)), error: null};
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

	const setMany = (owner: Owner, fields: Record<string, Value>) => {
		const relied = [...Object.keys(fields), ...owner === null ? affectedFields(field => field in fields) : []];
		setBase(before => new Map([
			...before, ...relied.map((field): [string, Value] => [keyOf(owner, field), savedOf(owner, field)]),
		]));
		setEdits(before => Object.entries(fields).reduce(
			(next, [field, value]) => withEdit(next, savedOf(owner, field), {owner, field, value}), before,
		));
	};

	/** The next review starts from these values, so a refused draft can be saved after another look. */
	function rebase(latest: ReadonlyMap<string, Value>) {
		const keys = reviewed.pending.map(({owner, field}) => keyOf(owner, field));
		setSaved(before => new Map([...before ?? [], ...latest]));
		setBase(before => new Map([...before, ...keys.map((key): [string, Value] => [key, latest.get(key) ?? null])]));
		setEdits(before => new Map([...before].filter(([key, edit]) => (
			!keys.includes(key) || edit.value !== latest.get(key)
		))));
	}

	/** Read again what the save relies on. Throws, before anything is stored, when it is not what was reviewed. */
	async function verify(nameOf: SaveOptions["nameOf"], plugins?: Choices) {
		const scopes = reviewScopes(reviewed, plugins);
		const maintenance = scopes.get("instance");
		const routed = maintenance === undefined ? [] : instanceIds;
		const owners = new Set([...reviewed.pending.map(({owner}) => owner), ...routed]);
		const configs = new Map(await Promise.all([...owners].map(
			async owner => [owner, await readConfig(control, owner)] as const,
		)));
		const latest = new Map([...configs].flatMap(([owner, config]) => valuesOf(owner, config)));
		rebase(latest);
		verifyReviewed(reviewed, latest, nameOf);
		const notices = plugins && mergeNotices(
			savedOf(null, PLUGIN_NOTIFICATIONS), latest.get(keyOf(null, PLUGIN_NOTIFICATIONS)), plugins,
		);
		verifyDefaultChannels(reviewed, latest, scopes, instanceIds.length > 0);
		for (const id of routed) {
			verifyInstanceChannels(reviewed, latest, maintenance === true, id, configs.get(id));
		}
		return notices;
	}

	/**
	 * Store every value that was changed. Nothing is stored while one of them cannot be used.
	 * A value that fails to store keeps its edit, with every one after it.
	 */
	async function save({isRefused, nameOf, onTokenStored, onAllStored}: SaveOptions) {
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
			const patch = noticeDraft ? changedChoices(savedOf(null, PLUGIN_NOTIFICATIONS), noticeDraft) : undefined;
			const mergedNotices = await verify(nameOf, patch);
			// The controller can still refuse its settings, so they go before any per-instance writes.
			const ordered = [...writes].sort(([a], [b]) => Number(b === null) - Number(a === null));
			for (const [owner, fields] of ordered) {
				if (owner === null) {
					const update = controllerUpdate(reviewed, fields, patch);
					const guarded = templateRequest(update, savedOf);
					if (guarded) {
						const plugins = await control.send(guarded);
						Object.assign(fields, PLUGIN_TEMPLATES in fields ? {[PLUGIN_TEMPLATES]: plugins ?? ""} : {});
					} else {
						await control.send(new lib.ControllerConfigSetRequest(update));
					}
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
			// A setting that was edited again meanwhile is now an edit of what this save stored.
			setBase(before => new Map([
				...before, ...[...stored].filter(([key]) => key !== keyOf(null, PLUGIN_NOTIFICATIONS)),
			]));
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
