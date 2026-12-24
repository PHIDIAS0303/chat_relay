import {useEffect, useState} from "react";
import {Button, Select} from "antd";
import {isDiscordId} from "../lib/channels.js";
import {useLookups} from "./DiscordLookupContext.js";
import {useLookup} from "./SelectById.js";

const MOST_PEOPLE = 25;

function Username({guild, id}: {guild: string, id: string}) {
	const answer = useLookup(useLookups().people, guild ? `${guild}/${id}` : null);
	if (!answer || answer.state === "asking") { return "…"; }
	if (answer.state === "failed" || !answer.result.listed) { return "Discord did not answer"; }
	return answer.result.people.find(person => person.id === id)?.username ?? "Nobody on this Discord server";
}

/** Find somebody by the start of their username, or by their Discord user ID. */
function AddPerson({guild, chosen, onAdd}: {guild: string, chosen: readonly string[], onAdd(id: string): void}) {
	const [typed, setTyped] = useState("");
	const [asked, setAsked] = useState("");
	// Discord is asked when the typing stops, and not for each letter.
	useEffect(() => {
		const timer = window.setTimeout(() => setAsked(typed.trim()), 300);
		return () => window.clearTimeout(timer);
	}, [typed]);
	const text = typed.trim();
	// Results for what was typed before could give access to the wrong person.
	const current = text === asked;
	const answer = useLookup(useLookups().people, guild && asked ? `${guild}/${asked}` : null);
	const found = current && answer?.state === "answered" ? answer.result.people : [];
	const options = found.map(({id, username}) => ({value: id, label: `${username} · ${id}`}));
	// Somebody can be chosen before they join, or while Discord cannot be asked.
	if (current && isDiscordId(text) && !found.length && answer?.state !== "asking") {
		options.push({value: text, label: `Use the ID ${text}`});
	}
	let empty = "Type the start of a username, or a Discord user ID";
	if (text && (!current || answer?.state === "asking")) {
		empty = "Searching…";
	} else if (text) {
		empty = answer?.state === "answered" && answer.result.listed ? "Nobody found"
			: "Discord did not answer. You can enter a Discord user ID.";
	}
	return <Select aria-label="Add a person" showSearch value={null} placeholder="Add a person"
		disabled={!guild || chosen.length >= MOST_PEOPLE} searchValue={typed} onSearch={setTyped} filterOption={false}
		options={options.filter(({value}) => !chosen.includes(value))} notFoundContent={empty}
		onSelect={(id: string | null) => { if (id) { onAdd(id); } setTyped(""); }} />;
}

/** The people who can use a command. Access goes by their ID, because names can change. */
export function People({guild, value, onChange}: {
	guild: string, value: readonly string[], onChange(ids: string[]): void,
}) {
	return <>
		{value.length > 0 && <table className="cr-form-table" aria-label="People who can use it">
			<thead><tr><th>Discord user ID</th><th>Username</th><th /></tr></thead>
			<tbody>{value.map(id => <tr key={id}>
				<td><code>{id}</code></td>
				<td><Username guild={guild} id={id} /></td>
				<td><Button size="small" aria-label={`Remove ${id}`}
					onClick={() => onChange(value.filter(one => one !== id))}>Remove</Button></td>
			</tr>)}</tbody>
		</table>}
		<AddPerson guild={guild} chosen={value} onAdd={id => onChange([...value, id])} />
	</>;
}
