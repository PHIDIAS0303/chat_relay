import {useEffect, useState} from "react";
import {Avatar, Checkbox} from "antd";
import {discordImageUrl} from "../index.js";
import {MAX_GRANTS} from "../lib/discordCommands.js";
import type {PeopleResult} from "../lib/lookupMessages.js";
import {useLookups} from "./DiscordLookupContext.js";
import {useLookup} from "./SelectById.js";

type Person = PeopleResult["people"][number];

function Identity({id, person, children}: {id: string, person?: Person, children?: React.ReactNode}) {
	return <span className="cr-person">
		{person && <span className="cr-person-name">
			<Avatar size="small" src={discordImageUrl("avatars", id, person.avatar)} alt="">
				{person.username.charAt(0).toUpperCase()}
			</Avatar>
			<span>@{person.username}</span>
		</span>}
		{children}
		<span className="cr-muted">ID {id}</span>
	</span>;
}

/** Only a successful lookup can tell us that a member has left. */
export function Member({guild, id}: {guild: string, id: string}) {
	const answer = useLookup(useLookups().people, `${guild}/${id}`);
	if (!answer || answer.state === "asking") { return <Identity id={id}>Loading…</Identity>; }
	if (answer.state !== "answered" || !answer.result.listed) {
		return <Identity id={id}>Discord did not answer</Identity>;
	}
	const person = answer.result.people.find(one => one.id === id);
	if (person) { return <Identity id={id} person={person} />; }
	return <Identity id={id}><span className="cr-gone">No longer on this Discord server</span></Identity>;
}

export function Choice({id, selected, onChange, children, disabled}: {
	id: string, selected: string[], disabled?: boolean, onChange(ids: string[]): void, children: React.ReactNode,
}) {
	const checked = selected.includes(id);
	return <Checkbox checked={checked} disabled={disabled || (!checked && selected.length >= MAX_GRANTS)}
		onChange={() => onChange(checked ? selected.filter(item => item !== id) : [...selected, id])}>
		{children}
	</Checkbox>;
}

/** Show selected members at rest. Search results must match both the current server and the latest input. */
export function People({guild, query, selected, onChange, matchingRoles}: {
	guild: string, query: string, selected: string[], onChange(ids: string[]): void, matchingRoles: boolean,
}) {
	const [asked, setAsked] = useState("");
	useEffect(() => {
		const timer = window.setTimeout(() => setAsked(query), 300);
		return () => window.clearTimeout(timer);
	}, [query]);
	const key = guild && query && query === asked ? `${guild}/${query}` : null;
	const answer = useLookup(useLookups().people, key);
	if (!query) {
		if (!selected.length) { return null; }
		return <>
			<b className="cr-muted">People</b>
			{selected.map(id => <Choice key={id} id={id} selected={selected} onChange={onChange}>
				<Member guild={guild} id={id} />
			</Choice>)}
		</>;
	}
	if (!answer || answer.state === "asking") { return <span role="status">Searching…</span>; }
	if (answer.state !== "answered" || !answer.result.listed) {
		return <span role="status">Discord did not answer. Try again later.</span>;
	}
	if (!answer.result.people.length) { return matchingRoles ? null : <span role="status">Nobody found</span>; }
	return <>
		<b className="cr-muted">People</b>
		{answer.result.people.map(person => <Choice key={person.id} id={person.id}
			selected={selected} onChange={onChange}>
			<Identity id={person.id} person={person} />
		</Choice>)}
	</>;
}
