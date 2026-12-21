import {useContext, useEffect, useLayoutEffect, useRef, useState} from "react";
import {ControlContext, useAccount} from "@clusterio/web_ui";
import {Avatar, Input, Modal, Spin} from "antd";
import {
	EMOJI_NAME, ExternalEmojisRequest, REMOVE_EMOJI_PERMISSION, RemoveEmojiRequest,
	RenameEmojiRequest, RESERVED_EMOJI_NAME,
} from "../index.js";

interface Entry {id: string; name: string}

export interface OtherEmojiProps {
	applicationId: string;
	serverId?: string;
	destination: string;
	disabled: boolean;
	onBusy(value: boolean): void;
	onRemoved(): void;
}

function EmojiIcon({entry}: {entry: Entry}) {
	const [failed, setFailed] = useState(false);
	if (failed) { return <Avatar shape="square">{entry.name[0]}</Avatar>; }
	return <img alt="" width={32} height={32} loading="lazy" referrerPolicy="no-referrer"
		onError={() => setFailed(true)} src={`https://cdn.discordapp.com/emojis/${entry.id}.png?size=32`} />;
}

export function OtherEmojis({
	applicationId, serverId, destination, disabled, onBusy, onRemoved, query, setQuery, onEditing,
}: OtherEmojiProps & {
	query: string; setQuery(query: string): void; onEditing(value: boolean): void;
}) {
	const control = useContext(ControlContext);
	const mayRemove = useAccount().hasPermission(REMOVE_EMOJI_PERMISSION);
	const [entries, setEntries] = useState<Entry[]>();
	const [editing, edit] = useState<Entry>();
	const [removing, confirmRemoval] = useState<Entry>();
	const removeTrigger = useRef<HTMLButtonElement | null>(null);
	const submitted = useRef(false);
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

	const search = query.trim().toLowerCase().replace(/^:|:$/g, "");
	const visible = entries?.filter(entry => entry.name.toLowerCase().includes(search));
	useEffect(() => {
		onEditing(Boolean(editing || removing));
		return () => onEditing(false);
	}, [onEditing, editing, removing]);
	useEffect(() => {
		if (!removing) {
			removeTrigger.current?.focus();
			removeTrigger.current = null;
		}
	}, [removing]);
	const duplicate = entries?.some(entry => (
		entry.id !== editing?.id && entry.name.toLowerCase() === name.toLowerCase()
	));
	let invalid = duplicate ? "That name is already taken." : "";
	if (!EMOJI_NAME.test(name)) { invalid = "Use 2–32 letters (A–Z, a–z), digits or underscores."; }
	if (RESERVED_EMOJI_NAME.test(name)) { invalid = "This name is reserved for Chat Relay icons."; }
	const save = async () => {
		if (!editing || busy || disabled || removing || invalid || name === editing.name || !entries) { return; }
		setBusy(true);
		onBusy(true);
		try {
			const request = new RenameEmojiRequest(applicationId, editing.id, editing.name, name,
				serverId, serverId && destination);
			const changed = await control.send(request);
			if (changed.id !== editing.id || changed.name !== name) { throw new Error("Rename unconfirmed"); }
			setEntries(entries.map(entry => (entry.id === changed.id ? changed : entry)));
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
		if (!mayRemove || disabled || busy || editing || submitted.current) { return; }
		if (!removing || !entries?.includes(removing)) { return; }
		submitted.current = true;
		setBusy(true);
		onBusy(true);
		try {
			await control.send(new RemoveEmojiRequest(applicationId, removing.id, removing.name,
				serverId, serverId && destination));
		} catch {
			setEntries(undefined);
			setError("Couldn’t confirm the removal. Refresh to check which emojis remain before trying again.");
			return;
		} finally {
			confirmRemoval(undefined);
			submitted.current = false;
			setBusy(false);
			onBusy(false);
		}
		onRemoved();
	}
	const blockEdits = Boolean(disabled || busy || editing || removing);
	return <section className="ir-other" aria-label="Other emojis">
		{notice && <p role="status">{notice}</p>}
		{error && <p role="alert">{error}</p>}
		{!error && !visible && <Spin />}
		{visible?.length === 0 && <p>{query ? "No matching emojis." : "No editable emojis outside Chat Relay."}</p>}
		{visible && <div className="ir-other-list">
			{visible.map(entry => <div key={entry.id} className="ir-line">
				<EmojiIcon entry={entry} />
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
						<span>:{entry.name}:</span>
						<div className="ir-other-actions">
							<button disabled={blockEdits} aria-label={`Rename ${entry.name}`} onClick={() => {
								setNotice("");
								setName(entry.name);
								edit(entry);
							}}>Rename</button>
							{mayRemove && <button className="ir-remove" disabled={blockEdits}
								aria-label={`Remove ${entry.name}`} onClick={event => {
									removeTrigger.current = event.currentTarget;
									setNotice("");
									confirmRemoval(entry);
								}}>Remove</button>}
						</div>
					</>}
			</div>)}
		</div>}
		{mayRemove && !disabled && removing && <Modal open title="Remove emoji?" width={440}
			onCancel={() => { if (!busy) { confirmRemoval(undefined); } }} onOk={remove}
			closable={!busy} keyboard={!busy} maskClosable={!busy} confirmLoading={busy}
			okText="Remove emoji" okButtonProps={{danger: true}} cancelButtonProps={{disabled: busy, autoFocus: true}}>
			<div className="cr-dialog">
				<div>This permanently deletes <strong>:{removing.name}:</strong> from the Discord{" "}
					{serverId ? "server" : "app"} <strong>{destination}</strong> ({serverId ?? applicationId}).</div>
				<div>Older messages may no longer display this emoji.</div>
			</div>
		</Modal>}
	</section>;
}
