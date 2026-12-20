import {useContext, useEffect, useState} from "react";
import {ControlContext} from "@clusterio/web_ui";
import {Avatar, Button, Input, Modal, Spin} from "antd";
import {EMOJI_NAME, ExternalEmojisRequest, RenameEmojiRequest, RESERVED_EMOJI_NAME} from "../index.js";

interface Entry {id: string; name: string}

interface Props {
	applicationId: string;
	serverId?: string;
	destination: string;
	disabled: boolean;
}

export function OtherEmojis(props: Props) {
	const [open, setOpen] = useState(false);
	return <>
		<Button disabled={props.disabled} onClick={() => setOpen(true)}>Other emojis</Button>
		{open && !props.disabled && <Editor {...props} close={() => setOpen(false)} />}
	</>;
}

function EmojiIcon({entry}: {entry: Entry}) {
	const [failed, setFailed] = useState(false);
	if (failed) { return <Avatar shape="square">{entry.name[0]}</Avatar>; }
	return <img alt="" width={32} height={32} loading="lazy" referrerPolicy="no-referrer"
		onError={() => setFailed(true)} src={`https://cdn.discordapp.com/emojis/${entry.id}.png?size=32`} />;
}

function Editor({applicationId, serverId, destination, close}: Props & {close(): void}) {
	const control = useContext(ControlContext);
	const [entries, setEntries] = useState<Entry[]>();
	const [revision, refresh] = useState(0);
	const [search, setSearch] = useState("");
	const [editing, edit] = useState<Entry>();
	const [name, setName] = useState("");
	const [notice, setNotice] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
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
	}, [control, applicationId, serverId, destination, revision]);

	const query = search.trim().toLowerCase();
	const visible = entries?.filter(entry => entry.name.toLowerCase().includes(query));
	const duplicate = entries?.some(entry => (
		entry.id !== editing?.id && entry.name.toLowerCase() === name.toLowerCase()
	));
	let invalid = duplicate ? "That name is already taken." : "";
	if (!EMOJI_NAME.test(name)) { invalid = "Use 2–32 letters (A–Z, a–z), digits or underscores."; }
	if (RESERVED_EMOJI_NAME.test(name)) { invalid = "This name is reserved for Chat Relay icons."; }
	const save = async () => {
		if (!editing || busy || invalid || name === editing.name || !entries) { return; }
		setBusy(true);
		try {
			const request = new RenameEmojiRequest(applicationId, editing.id, editing.name, name,
				serverId, serverId && destination);
			const changed = await control.send(request);
			if (changed.id !== editing.id || changed.name !== name) { throw new Error("Rename unconfirmed"); }
			setEntries(entries.map(entry => (entry.id === changed.id ? changed : entry)));
			setNotice(`Renamed ${editing.name} to ${changed.name}.`);
			setSearch("");
		} catch {
			setEntries(undefined);
			setError("Couldn’t confirm the rename. Refresh to check the current names before trying again.");
		} finally {
			edit(undefined);
			setBusy(false);
		}
	};
	return <Modal open title={`Other emojis · ${destination}`} onCancel={close} footer={null}
		closable={!busy} maskClosable={!busy && !editing} keyboard={!busy && !editing}>
		<div className="ir-other">
			<p className="cr-muted">{serverId ? `Server ${serverId}` : `Application ${applicationId}`}</p>
			<div className="ir-toolbar">
				<Input type="search" placeholder="Search emojis" aria-label="Search emojis"
					disabled={busy || Boolean(editing)}
					value={search} onChange={event => setSearch(event.target.value)} />
				<Button disabled={busy || Boolean(editing) || (!entries && !error)} onClick={() => {
					setError("");
					setNotice("");
					setEntries(undefined);
					refresh(n => n + 1);
				}}>Refresh</Button>
			</div>
			{notice && <p role="status">{notice}</p>}
			{error && <p role="alert">{error}</p>}
			{!error && !visible && <Spin />}
			{visible?.length === 0 && <p>{query ? "No matching emojis." : "No editable emojis outside Chat Relay."}</p>}
			{visible && <div className="ir-other-list">
				{visible.map(entry => <div key={entry.id} className="ir-line">
					<EmojiIcon entry={entry} />
					{entry.id === editing?.id ? <>
							<Input autoFocus aria-label="Emoji name" value={name} disabled={busy}
								onChange={event => setName(event.target.value)}
								onKeyDown={event => {
									if (event.key === "Escape") { event.stopPropagation(); edit(undefined); }
								}} />
							<Button disabled={busy} onClick={() => edit(undefined)}>Cancel</Button>
							<Button type="primary" loading={busy} disabled={Boolean(invalid) || entry.name === name}
								onClick={save}>Save name</Button>
							{invalid && <span role="alert">{invalid}</span>}
						</> : <>
							<span>{entry.name}</span>
							<Button disabled={Boolean(editing)} aria-label={`Rename ${entry.name}`}
								onClick={() => {
									setNotice("");
									setName(entry.name);
									edit(entry);
								}}>Rename</Button>
						</>}
				</div>)}
			</div>}
		</div>
	</Modal>;
}
