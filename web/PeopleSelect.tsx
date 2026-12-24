import {useEffect, useState} from "react";
import {Select} from "antd";
import {isDiscordId} from "../lib/channels.js";
import {useLookups} from "./DiscordLookupContext.js";
import {useLookup} from "./SelectById.js";

function PersonName({guild, id}: {guild: string, id: string}) {
	const answer = useLookup(useLookups().people, guild ? `${guild}/${id}` : null);
	const person = answer?.state === "answered" ? answer.result.people.find(one => one.id === id) : undefined;
	return <span title={id}>{person?.name ?? id}</span>;
}

/** Find people on a Discord server by the start of their name, or by their Discord ID. */
export function PeopleSelect({guild, value, onChange, ...rest}: {
	guild: string, value: string[], onChange: (ids: string[]) => void, "aria-label": string,
}) {
	const [typed, setTyped] = useState("");
	const [text, setText] = useState("");
	// Discord is asked when the typing stops, and not for each letter.
	useEffect(() => {
		const timer = window.setTimeout(() => setText(typed.trim()), 300);
		return () => window.clearTimeout(timer);
	}, [typed]);
	const answer = useLookup(useLookups().people, guild && text ? `${guild}/${text}` : null);
	const found = answer?.state === "answered" ? answer.result.people : [];
	const options = found.map(({id, name, username}) => ({value: id, label: `${name} (${username})`}));
	// Somebody can be chosen before they join, or while Discord cannot be asked.
	if (isDiscordId(text) && !found.length && answer?.state !== "asking") {
		options.push({value: text, label: `Use the ID ${text}`});
	}
	let empty = "Type the start of a name, or a Discord user ID";
	if (text && answer?.state === "asking") {
		empty = "Searching…";
	} else if (text) {
		empty = answer?.state === "answered" && answer.result.listed ? "Nobody found"
			: "Discord did not answer. You can enter a Discord user ID.";
	}
	return <Select {...rest} mode="multiple" value={value} onChange={onChange} disabled={!guild}
		filterOption={false} onSearch={setTyped} options={options} notFoundContent={empty}
		labelRender={({value: id}) => <PersonName guild={guild} id={String(id)} />} />;
}
