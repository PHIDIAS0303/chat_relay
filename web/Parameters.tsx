import {Button, Input, Select} from "antd";
import {commandLine, type CommandParameter, type DiscordCommand} from "../lib/discordCommands.js";

const TYPES: {value: CommandParameter["type"], label: string}[] = [
	{value: "player", label: "Player"}, {value: "text", label: "Text, one word"}, {value: "number", label: "Number"},
];
const EXAMPLES: Record<CommandParameter["type"], string | number> = {player: "Ada", text: "word", number: 10};

/** What people fill in when they use a command. The game gets the values in the order of the rows. */
export function Parameters({value, onChange}: {
	value: readonly CommandParameter[], onChange(next: CommandParameter[]): void,
}) {
	const change = (row: number, next: Partial<CommandParameter>) => (
		onChange(value.map((parameter, index) => (index === row ? {...parameter, ...next} : parameter)))
	);
	return <>
		{value.length > 0 && <table className="cr-form-table" aria-label="Parameters">
			<thead><tr><th>Name</th><th>Type</th><th>Hint in Discord</th><th /></tr></thead>
			{/* The place of a row is what it is: parameters go to the game by their order. */}
			<tbody>{value.map(({name, type, description}, row) => <tr key={row}>
				<td><Input aria-label={`Name of parameter ${row + 1}`} value={name} maxLength={32} placeholder="player"
					onChange={event => change(row, {name: event.target.value})} /></td>
				<td><Select aria-label={`Type of parameter ${row + 1}`} value={type} options={TYPES}
					onChange={next => change(row, {type: next})} /></td>
				<td><Input aria-label={`Hint for parameter ${row + 1}`} value={description} maxLength={100}
					onChange={event => change(row, {description: event.target.value})} /></td>
				<td><Button size="small" aria-label={`Remove parameter ${row + 1}`}
					onClick={() => onChange(value.filter((_parameter, index) => index !== row))}>Remove</Button></td>
			</tr>)}</tbody>
		</table>}
		<div>
			<Button size="small" disabled={value.length >= 10}
				onClick={() => onChange([...value, {name: "", type: "player", description: ""}])}>Add parameter</Button>
		</div>
	</>;
}

/** What people type in Discord, and what the game then runs. */
export function Example({name, command}: {name: string, command: DiscordCommand}) {
	const {parameters} = command;
	// While somebody types, two parameters can have the same name.
	const names = new Set(parameters.map(parameter => parameter.name));
	if (!parameters.length || names.has("") || names.size < parameters.length) { return null; }
	const values = Object.fromEntries(parameters.map(parameter => [parameter.name, EXAMPLES[parameter.type]]));
	const typed = parameters.map(parameter => `${parameter.name}:${values[parameter.name]}`).join(" ");
	return <span className="cr-muted" role="note" aria-label="Example">
		In Discord: <code>/{name || "name"} {typed}</code><br />
		The game runs: <code>{commandLine(command, values)}</code>
	</span>;
}
