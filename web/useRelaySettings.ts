import {useCallback, useContext, useEffect, useState, type ContextType} from "react";
import * as lib from "@clusterio/lib";
import {ControlContext, notifyErrorHandler} from "@clusterio/web_ui";
import {useLogger} from "./LoggerContext.js";
import {changedChoices, PLUGIN_NOTIFICATIONS} from "../lib/pluginSettings.js";
import {
	TOKEN, batches, keyOf, valuesOf, withEdit, withoutStored,
	type Edit, type Owner, type Value,
} from "../lib/settings.js";
import {
	affectedFields, controllerSettingsRequest, controllerUpdate, instanceSettingsRequest, mergeNotices,
	rebaseDraft, reviewedChannels, reviewedSettings, reviewScopes, verifyReviewed, type SettingsDraft,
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
	/** Reset temporary editor state only on an explicit discard or a completed save. */
	readonly draftId: number;
	readonly saving: boolean;
	readonly saveNotice?: string;
	dismissNotice: () => void;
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
	const logger = useLogger();
	const [saved, setSaved] = useState<ReadonlyMap<string, Value> | null>(null);
	const [unread, setUnread] = useState<ReadonlySet<Owner>>(new Set());
	const [{base, edits}, setDraft] = useState<SettingsDraft>({base: new Map(), edits: new Map()});
	const [draftId, setDraftId] = useState(0);
	const reviewed = reviewedSettings({saved, edits, base});
	const {savedOf, get} = reviewed;
	const [saving, setSaving] = useState(false);
	const [saveNotice, setSaveNotice] = useState<string>();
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
		setSaveNotice(undefined);
		setDraft(before => ({
			base: new Map([...before.base, ...affectedFields(owner, field => field in fields).map(
				(field): [string, Value] => [keyOf(owner, field), savedOf(owner, field)],
			)]),
			edits: Object.entries(fields).reduce(
				(next, [field, value]) => withEdit(next, savedOf(owner, field), {owner, field, value}), before.edits,
			),
		}));
	};

	/** The next review starts from these values, so a refused draft can be saved after another look. */
	function rebase(latest: ReadonlyMap<string, Value>) {
		setSaved(before => new Map([...before ?? [], ...latest]));
		setDraft(before => rebaseDraft(reviewed, latest, before));
	}

	/** Read each configuration in the review once. */
	async function readAgain(owners: readonly Owner[]) {
		const configs = await Promise.all(owners.map(async owner => valuesOf(owner, await readConfig(control, owner))));
		return new Map(configs.flat());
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
		let refresh: Iterable<Owner> | undefined;

		try {
			const refused = await Promise.all([...edits.values()].map(isRefused));
			if (refused.some(Boolean)) { return; }

			const writes = batches(edits.values());
			const noticeDraft = writes.get(null)?.[PLUGIN_NOTIFICATIONS];
			const patch = noticeDraft ? changedChoices(savedOf(null, PLUGIN_NOTIFICATIONS), noticeDraft) : undefined;
			const channels = reviewedChannels(reviewed, reviewScopes(reviewed, patch), instanceIds);
			const relied = [...reviewed.pending, ...channels];
			const owners = [...new Set(relied.map(({owner}) => owner))];
			const latest = await readAgain(owners);
			try {
				verifyReviewed(reviewed, relied, latest, nameOf);
				if (patch) {
					const current = latest.get(keyOf(null, PLUGIN_NOTIFICATIONS));
					mergeNotices(savedOf(null, PLUGIN_NOTIFICATIONS), current, patch);
				}
			} catch (error) {
				rebase(latest);
				throw error;
			}
			setSaved(before => new Map([...before ?? [], ...latest]));
			// The controller can still refuse its settings, so they go before any per-instance writes.
			const ordered = [...writes].sort(([a], [b]) => Number(b === null) - Number(a === null));
			const remaining = new Set(writes.keys());
			for (const [owner, fields] of ordered) {
				let result: Record<string, Value> = {};
				if (owner === null) {
					const update = controllerUpdate(reviewed, fields, patch);
					const guarded = controllerSettingsRequest(update, savedOf, channels);
					if (guarded) {
						refresh = owners;
						result = await control.send(guarded);
					} else {
						await control.send(new lib.ControllerConfigSetRequest(update));
					}
				} else {
					// A concurrent change can affect later rows too. Never re-open a completed row.
					refresh = remaining;
					result = await control.send(instanceSettingsRequest(owner, fields, savedOf));
				}
				remaining.delete(owner);
				refresh = undefined;

				for (const field of Object.keys(fields)) {
					const key = keyOf(owner, field);
					done.set(key, edits.get(key)!);
					if (field === TOKEN) {
						onTokenStored();
					} else {
						stored.set(key, result[field]);
					}
				}
			}
		} catch (err) {
			// Another admin may have saved between readAgain and the controller's comparison.
			// Refresh the refused review, never replay the write or discard a newer draft.
			let refreshFailed = false;
			if (refresh) {
				try { rebase(await readAgain([...refresh])); } catch {
					refreshFailed = true;
				}
			}
			// Keep both the warning and the next action visible. Unexpected errors can include private values.
			let message = "Could not confirm the save. Check your edits.";
			if (err instanceof lib.ValidationError) {
				message = err.message;
			} else {
				logger.error("[Chat Relay] Could not confirm a settings save.");
			}
			if (refreshFailed) { message += " We could not refresh the review. Check again before saving."; }
			setSaveNotice(message);
		} finally {
			// A setting that was edited again meanwhile is now an edit of what this save stored. Not so for plugin
			// notifications: other admins' events are stored with them, and the newer draft would turn those off.
			// Plugin templates are stored the same way, but cannot be edited while a save runs.
			setDraft(before => ({
				base: new Map([
					...before.base, ...[...stored].filter(([key]) => key !== keyOf(null, PLUGIN_NOTIFICATIONS)),
				]),
				edits: withoutStored(before.edits, done),
			}));
			setSaved(before => new Map([...before ?? [], ...stored]));
			if (done.size === edits.size) {
				setDraftId(id => id + 1);
				onAllStored();
			}
			setSaving(false);
		}
	}

	return {
		loaded: saved !== null,
		unread,
		reload: useCallback(() => setAsked(count => count + 1), []),
		edits,
		draftId,
		saving,
		saveNotice,
		dismissNotice: () => setSaveNotice(undefined),
		get,
		text: (owner, field) => {
			const value = get(owner, field);
			return typeof value === "string" ? value : null;
		},
		savedOf,
		set: (owner, field, value) => setMany(owner, {[field]: value}),
		setMany,
		discard: () => {
			setSaveNotice(undefined);
			setDraft({base: new Map(), edits: new Map()});
			setDraftId(id => id + 1);
		},
		save,
	};
}
