import {useLayoutEffect, useRef} from "react";
import {ArrowDownOutlined, ArrowUpOutlined, CloseOutlined, MessageOutlined, PlusOutlined} from "@ant-design/icons";
import {Button, Input, Select, type InputRef} from "antd";
import {
	commandLine, MAX_DESCRIPTION, MAX_NAME, MAX_PARAMETERS, NAME_PATTERN, type CommandParameter, type DiscordCommand,
} from "../lib/discordCommands.js";

const TYPES: {value: CommandParameter["type"], label: string}[] = [
	{value: "player", label: "Player"}, {value: "number", label: "Number"}, {value: "text", label: "Text (one word)"},
];
const EXAMPLES: Record<CommandParameter["type"], string | number> = {player: "Ada", text: "north", number: 10};

/** The order here is the order in which Factorio receives the values. */
export function Parameters({value, onChange}: {
	value: readonly CommandParameter[], onChange(next: CommandParameter[]): void,
}) {
	const fields = useRef<(InputRef | null)[]>([]);
	const focus = useRef<number>();
	useLayoutEffect(() => {
		if (focus.current !== undefined) { fields.current[focus.current]?.focus(); }
		focus.current = undefined;
	}, [value]);
	const update = (row: number, next: Partial<CommandParameter>) => (
		onChange(value.map((parameter, index) => (index === row ? {...parameter, ...next} : parameter)))
	);
	const move = (from: number, to: number) => {
		const next = [...value];
		next.splice(to, 0, ...next.splice(from, 1));
		onChange(next);
		focus.current = to;
	};
	const add = () => {
		onChange([...value, {name: "", type: "player", description: ""}]);
		focus.current = value.length;
	};
	return <div>
		{value.length > 0 && <>
			<b>Parameters</b>
			<div className="cr-muted">Factorio gets these values in order.
				{value.some(item => item.type === "player") && " Discord suggests online players."}</div>
		</>}
		{value.map(({name, type, description}, row) => <div key={row} className="cr-command-parameter">
			<label className="cr-field"><b>Name</b>
				<Input ref={field => { fields.current[row] = field; }} aria-label={`Name of parameter ${row + 1}`}
					maxLength={MAX_NAME} placeholder="player" value={name} required pattern={NAME_PATTERN}
					onChange={event => update(row, {name: event.target.value})} />
			</label>
			<div className="cr-field"><b>Type</b>
				<Select aria-label={`Type of parameter ${row + 1}`} value={type} options={TYPES} virtual={false}
					onChange={next => update(row, {type: next})} />
			</div>
			<label className="cr-field"><b>Hint in Discord</b>
				<Input aria-label={`Hint for parameter ${row + 1}`} value={description} maxLength={MAX_DESCRIPTION}
					placeholder="Choose a player" onChange={event => update(row, {description: event.target.value})} />
			</label>
			<div className="cr-command-tools">
				{value.length > 1 && <>
					<Button icon={<ArrowUpOutlined />} disabled={!row} aria-label={`Move up parameter ${row + 1}`}
						onClick={() => move(row, row - 1)} />
					<Button icon={<ArrowDownOutlined />} disabled={row === value.length - 1}
						aria-label={`Move down parameter ${row + 1}`} onClick={() => move(row, row + 1)} />
				</>}
				<Button icon={<CloseOutlined />} aria-label={`Remove parameter ${row + 1}`}
					onClick={() => onChange(value.filter((_item, index) => row !== index))} />
			</div>
		</div>)}
		{value.length < MAX_PARAMETERS ? <div className="cr-command-inline">
			<Button type="link" icon={<PlusOutlined aria-hidden />} onClick={add}>Add parameter</Button>
			{!value.length && <span className="cr-muted">For a value someone fills in</span>}
		</div> : <span className="cr-muted">{value.length} of {MAX_PARAMETERS} parameters</span>}
	</div>;
}

export function Example({name, command, instance}: {name: string, command: DiscordCommand, instance?: string}) {
	const {parameters} = command;
	const names = new Set(parameters.map(parameter => parameter.name));
	if (!name || !command.run || names.has("") || names.size < parameters.length) { return null; }
	const values = Object.fromEntries(parameters.map(parameter => [parameter.name, EXAMPLES[parameter.type]]));
	return <section className="cr-panel">
		<div className="cr-between"><h3><MessageOutlined />Discord preview</h3>
			<span className="cr-muted">Sample data</span></div>
		<div className="cr-command-example" role="note" aria-label="Example">
			<div><span className="cr-muted">In Discord</span><code>/{name}
				{command.servers.length > 1 && <> <mark>server: {instance}</mark></>}
				{parameters.map(item => <span key={item.name}> <mark>{item.name}: {values[item.name]}</mark></span>)}
			</code></div>
			<div><span className="cr-muted">Factorio gets</span><code>{commandLine(command, values)}</code></div>
		</div>
		<p className="cr-muted">Only the person who runs it sees the reply in Discord.</p>
	</section>;
}
