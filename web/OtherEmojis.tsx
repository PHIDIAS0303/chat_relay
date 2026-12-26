import {useContext, useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {ControlContext, useAccount} from "@clusterio/web_ui";
import {Avatar, Input, Spin} from "antd";
import {
	EMOJI_NAME, ExternalEmojisRequest, REMOVE_EMOJI_PERMISSION, RemoveEmojiRequest,
	RenameEmojiRequest, RESERVED_EMOJI_NAME,
} from "../index.js";

import type {IconReport, ReportRow} from "../lib/iconReport.js";
import {categoryNames, filterType, nameIndex, normalized} from "./emojiCatalog.js";
import {RemovalDialog, removalLabel, SelectionBar, useRemovalQueue} from "./EmojiRemoval.js";
import {useGrowingList} from "./useGrowingList.js";

interface Entry {id: string; name: string; separateQuota?: boolean}

export interface OtherEmojiProps {
	applicationId: string;
	serverId?: string;
	destination: string;
	disabled: boolean;
	onBusy(value: boolean): void;
	onRemoved(status: string): void;
}

function EmojiIcon({entry}: {entry: Entry}) {
	const [failed, setFailed] = useState(false);
	if (failed) { return <Avatar shape="square">{entry.name[0]}</Avatar>; }
	return <img alt="" width={32} height={32} loading="lazy" referrerPolicy="no-referrer"
		onError={() => setFailed(true)} src={`https://cdn.discordapp.com/emojis/${entry.id}.png?size=32`} />;
}

function OtherSelection({entries, visible, selected, select, blocked, server, confirm, only, review}: {
	only: boolean; review(): void;
	entries?: Entry[]; visible?: Entry[]; selected: Set<string>; select(next: Set<string>): void;
	blocked: boolean; server: boolean; confirm(entries: Entry[], trigger: HTMLButtonElement): void;
}) {
	if (!entries?.length || !visible || (!visible.length && !selected.size)) { return null; }
	const targets = entries.filter(entry => selected.has(entry.id));
	return <SelectionBar scope="unlinked" only={only} review={review}
		matches={visible.map(e => e.id)} selected={selected} choose={select} busy={blocked}>
		{targets.length > 0 && <button className="ir-remove" disabled={blocked}
			onClick={event => confirm(targets, event.currentTarget)}>
			{removalLabel(targets.length, server)}
		</button>}
	</SelectionBar>;
}

function validateName(entries: Entry[] | undefined, editing: Entry | undefined, name: string) {
	if (RESERVED_EMOJI_NAME.test(name)) { return "This name is reserved for Chat Relay icons."; }
	if (!EMOJI_NAME.test(name)) { return "Use 2–32 letters (A–Z, a–z), digits or underscores."; }
	const duplicate = entries?.some(entry => (
		entry.id !== editing?.id && entry.name.toLowerCase() === name.toLowerCase()
	));
	return duplicate ? "That name is already taken." : "";
}

function noResults(query: string, filter: string) {
	if (query || filter !== "other") { return "No matching emojis."; }
	return "No editable emojis outside Chat Relay.";
}

function emptyCombined(combined: boolean, visible: Entry[] | undefined, selected: Set<string>,
	notice: string, error: string) {
	return combined && visible?.length === 0 && !notice && !error && !selected.size;
}

function useExternalSelection(active: boolean) {
	const [selected, select] = useState(new Set<string>());
	const [only, setOnly] = useState(false);
	if (only && (!active || !selected.size)) { setOnly(false); }
	return [selected, select, only, () => setOnly(!only)] as const;
}

function filterEntries(entries: Entry[] | undefined, query: string, selected: Set<string>, only: boolean,
	filter: string, names: Map<string, ReportRow[]>) {
	const search = normalized(query);
	return entries?.filter(entry => {
		if (only) { return selected.has(entry.id); }
		const rows = names.get(entry.name.toLowerCase()) ?? [];
		const unrestricted = filter === "other" || filter === "all";
		const nameMatch = normalized(entry.name).includes(search);
		return (unrestricted && nameMatch) || rows.some(row => (
			(unrestricted || filterType(row) === filter) && (nameMatch || normalized(row.label).includes(search))
		));
	});
}

function UnlinkedName({name, matches}: {name: string; matches?: ReportRow[]}) {
	const types = new Set(matches?.map(row => categoryNames[row.category]));
	return <span><code>:{name}:</code>
		<small>Unlinked{types.size > 0 && ` · Name matches ${[...types].join(", ")}`}</small>
	</span>;
}

export function OtherEmojis({
	applicationId, serverId, destination, disabled, onBusy, onRemoved, query, setQuery, onEditing,
	combined, active: shown, onCount, report, filter,
}: OtherEmojiProps & {
	onCount(count: number): void; report: IconReport | null; filter: string;
	active: boolean; combined: boolean; query: string; setQuery(query: string): void; onEditing(value: boolean): void;
}) {
	const control = useContext(ControlContext);
	const mayRemove = useAccount().hasPermission(REMOVE_EMOJI_PERMISSION);
	const [entries, setEntries] = useState<Entry[]>();
	const [editing, edit] = useState<Entry>();
	const [selected, select, only, review] = useExternalSelection(shown);
	const [removing, confirmRemoval] = useState<Entry[]>();
	const {run, progress} = useRemovalQueue(Boolean(mayRemove && !disabled), entries);
	const removeTrigger = useRef<HTMLButtonElement | null>(null);
	const [name, setName] = useState("");
	const [notice, setNotice] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	// The search outlives this destination's editor when navigating through history.
	const mounted = useRef(false);
	useLayoutEffect(() => {
		mounted.current = true;
		return () => { mounted.current = false; };
	}, []);
	// Restoring access must never reopen an old confirmation.
	if (removing && (!mayRemove || disabled)) { confirmRemoval(undefined); }
	if (!mayRemove && selected.size) { select(new Set()); }
	useEffect(() => {
		let active = true;
		void control.send(new ExternalEmojisRequest(serverId)).then(result => {
			if (!active) { return; }
			if (result.applicationId !== applicationId || result.serverId !== serverId
				|| (serverId && result.serverName !== destination)) {
				throw new Error("Destination changed");
			}
			if (!result.canRename) {
				setError("The bot needs Manage Expressions to rename other people’s server emojis.");
				return;
			}
			setEntries(result.emojis);
		}).catch(() => {
			if (active) { setError("Couldn’t load editable emojis. Check access and refresh."); }
		});
		return () => { active = false; };
	}, [control, applicationId, serverId, destination]);

	useEffect(() => {
		onCount(entries?.length ?? 0);
		return () => onCount(0);
	}, [entries, onCount]);

	const names = useMemo(() => nameIndex(report?.rows ?? []), [report]);
	const visible = filterEntries(entries, query, selected, only, filter, names);
	const {shown: rows, more} = useGrowingList(visible ?? [], query + filter + only);
	useEffect(() => {
		onEditing(Boolean(editing || removing || only));
		return () => onEditing(false);
	}, [onEditing, editing, removing, only]);
	useEffect(() => {
		if (!removing) {
			removeTrigger.current?.focus();
			removeTrigger.current = null;
		}
	}, [removing]);
	const invalid = validateName(entries, editing, name);
	const save = async () => {
		if (!editing || busy || disabled || removing || invalid || name === editing.name || !entries) { return; }
		setBusy(true);
		onBusy(true);
		try {
			const request = new RenameEmojiRequest(applicationId, editing.id, editing.name, name,
				serverId, serverId && destination);
			const changed = await control.send(request);
			if (changed.id !== editing.id || changed.name !== name) { throw new Error("Rename unconfirmed"); }
			setEntries(entries.map(entry => (entry.id === changed.id ? {...entry, name: changed.name} : entry)));
			setNotice(`${destination} · Renamed :${editing.name}: to :${changed.name}:.`);
			if (mounted.current) { setQuery(""); }
		} catch {
			setEntries(undefined);
			setError("Couldn’t confirm the rename. Refresh to check the current names before trying again.");
		} finally {
			edit(undefined);
			setBusy(false);
			onBusy(false);
		}
	};
	async function remove() {
		if (!mayRemove || disabled || busy || editing || !removing || !entries) { return; }
		if (removing.some(entry => !entries.includes(entry))) { return; }
		setBusy(true);
		onBusy(true);
		const outcome = await run(removing, entry => control.send(new RemoveEmojiRequest(
			applicationId, entry.id, entry.name, serverId, serverId && destination,
		)));
		if (!outcome) { return; }
		confirmRemoval(undefined);
		setBusy(false);
		onBusy(false);
		if (outcome.failed) {
			if (!mounted.current || removing.length > 1) {
				onRemoved(`Couldn’t confirm removal. ${outcome.count} confirmed. Check the refreshed list.`);
				return;
			}
			setEntries(undefined);
			setError(`Couldn’t confirm the removal. ${outcome.count} confirmed. Refresh to check which emojis remain.`);
			return;
		}
		const stopped = outcome.count < removing.length ? "Stopped. " : "";
		onRemoved(`${stopped}Removed ${outcome.count} of ${removing.length} from ${destination}.`);
	}
	function confirm(targets: Entry[], trigger: HTMLButtonElement) {
		removeTrigger.current = trigger;
		setNotice("");
		confirmRemoval(targets);
	}
	const blockEdits = [disabled, busy, editing, removing].some(Boolean);
	if (!shown || emptyCombined(combined, visible, selected, notice, error)) { return null; }
	return <section className="ir-other" aria-label="Unlinked Discord emojis">
		<h4 hidden={!combined}>Unlinked Discord emojis</h4>
		{notice && <p role="status">{notice}</p>}
		{error && <p role="alert">{error}</p>}
		{!error && !visible && <Spin />}
		{visible?.length === 0 && <p>{noResults(query, filter)}</p>}
		{mayRemove && <OtherSelection only={only} review={review} entries={entries} visible={visible}
			selected={selected} select={select} blocked={blockEdits} server={Boolean(serverId)} confirm={confirm} />}
		{visible && <div className="ir-other-list">
			{rows.map(entry => <div key={entry.id} className="ir-line">
				<div className="ir-other-icon">
					{mayRemove && <input type="checkbox" disabled={blockEdits} aria-label={entry.name}
						checked={selected.has(entry.id)} onChange={() => {
							const next = new Set(selected);
							if (!next.delete(entry.id)) { next.add(entry.id); }
							select(next);
						}} />}
					<EmojiIcon entry={entry} />
				</div>
				{entry.id === editing?.id ? <>
						<Input autoFocus aria-label="Emoji name" value={name} disabled={busy} onPressEnter={save}
							onChange={event => setName(event.target.value)}
							onKeyDown={event => {
								if (event.key === "Escape") { event.stopPropagation(); edit(undefined); }
							}} />
						<button disabled={busy} onClick={() => edit(undefined)}>Cancel</button>
						<button className="ir-primary" disabled={busy || Boolean(invalid) || entry.name === name}
							onClick={save}>{busy ? "Renaming…" : "Save name"}</button>
						{invalid && <span role="alert">{invalid}</span>}
					</> : <>
						<UnlinkedName name={entry.name} matches={names.get(entry.name.toLowerCase())} />
						<div className="ir-other-actions">
							<button disabled={blockEdits} aria-label={`Rename ${entry.name}`} onClick={() => {
								setNotice("");
								setName(entry.name);
								edit(entry);
							}}>Rename</button>
							{mayRemove && <button className="ir-remove" disabled={blockEdits}
								aria-label={`Remove from Discord: ${entry.name}`}
								onClick={event => confirm([entry], event.currentTarget)}>
								Remove from Discord
							</button>}
						</div>
					</>}
			</div>)}
			{more}
		</div>}
		{mayRemove && !disabled && removing && <RemovalDialog entries={removing}
			name={destination} destinationId={serverId ?? applicationId} server={Boolean(serverId)}
			progress={progress} busy={busy} close={() => confirmRemoval(undefined)} confirm={remove} />}
	</section>;
}
