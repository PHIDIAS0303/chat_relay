import {BellOutlined, EditOutlined, InfoCircleOutlined} from "@ant-design/icons";
import {Button, Switch, Tooltip, Typography} from "antd";
import {type ReactNode, useEffect, useId, useState} from "react";
import {NOTICES, type PluginTemplateNotice} from "../index.js";
import {
	choices, disabled, initialChoices, MAX_PLUGIN_NOTICES, PLUGIN_NOTIFICATIONS, sameChoice, usedPlaces, type Choices,
	withDefaults,
} from "../lib/pluginSettings.js";
import {DETECT_TRANSFERS} from "../lib/settings.js";
import {templateKind} from "../lib/templates.js";
import {TemplateIcon} from "./TemplatePicker.js";
import {PluginGroup} from "./PluginGroup.js";
import type {ChannelRow} from "./useChannelRouting.js";
import type {RelaySettings} from "./useRelaySettings.js";
import {useNoticeRoutes} from "./useNoticeRoutes.js";

type Choice = Choices[string];
type Pair = [regular: boolean, maintenance: boolean];
const builtIns = Object.values(NOTICES).filter(item => item !== NOTICES.LEAVE);

interface Props {
	settings: RelaySettings;
	separate: boolean;
	canWriteController: boolean;
	events: PluginTemplateNotice[];
	rows: ChannelRow[];
	openTemplates: (event: string) => void;
}

interface Notice {
	field: string;
	label: string;
	event: string;
	note?: ReactNode;
	locked?: Pair;
}

function destinations({enabled, maintenance, both}: Choice, separate: boolean): Pair {
	return [enabled && (!separate || !maintenance || Boolean(both)), enabled && separate && maintenance];
}

// An off → on → off round trip must not create a dormant route or take a plugin slot.
function update(value: Choice, saved: Choice, [regular, maintenance]: Pair, separate: boolean): Choice {
	if (!regular && !maintenance && !saved.enabled) { return saved; }
	if (!separate || !(regular || maintenance)) { return {...value, enabled: regular}; }
	return {enabled: true, maintenance, both: regular && maintenance};
}

function ChannelAccessHint({separate}: {separate: boolean}) {
	const [open, setOpen] = useState(false);
	// Hover can open the hint while the keyboard is still in another field.
	useEffect(() => {
		if (!open) { return; }
		const dismiss = (event: KeyboardEvent) => {
			if (event.key === "Escape") { setOpen(false); }
		};
		document.addEventListener("keydown", dismiss);
		return () => document.removeEventListener("keydown", dismiss);
	}, [open]);
	const hint = separate
		? "Use Regular for public chat. For staff alerts, restrict the channel in Discord and " +
			"check only Maintenance. Check both to send to both channels. Clear both to turn the alert off."
		: "Enabled notifications go to the regular channel. Set who can read it in Discord.";
	return <Tooltip trigger={["hover", "focus"]} title={hint} open={open} onOpenChange={setOpen}>
		<button type="button" className="cr-info" aria-label="About Discord channel access"
			onClick={event => {
				event.currentTarget.focus();
				setOpen(true);
			}}>
			<InfoCircleOutlined />
		</button>
	</Tooltip>;
}

export function Notifications({settings, separate, canWriteController, events, rows, openTemplates}: Props) {
	const {get, savedOf, setMany} = settings;
	const preferences = choices(settings.text(null, PLUGIN_NOTIFICATIONS));
	const original = choices(settings.savedOf(null, PLUGIN_NOTIFICATIONS));
	const full = usedPlaces(preferences) >= MAX_PLUGIN_NOTICES;
	const defaults = initialChoices(events);
	const current = withDefaults(preferences, defaults, separate);
	const standing = withDefaults(original, defaults, separate);
	const usesPlace = (key: string) => usedPlaces({[key]: preferences[key] ?? disabled}) > 0;
	const routes = useNoticeRoutes(rows);
	const idPrefix = useId();

	function row({field, label, event, note, locked}: Notice, values: Choice[], saved: Choice[],
		save: (next: Choice[]) => void) {
		const joint = field === NOTICES.JOIN.field;
		const editor = (id: string, name: string) => <div className="cr-notice-label">
			<TemplateIcon id={id} />{name}
			<Button type="link" size="small" aria-label={`Edit ${name} template`} icon={<EditOutlined />}
				onClick={() => openTemplates(id)} />
		</div>;
		const targets = field === NOTICES.HOST.field ? routes.host : routes.instances;
		const pairs = values.map(value => destinations(value, separate));
		const issues = [...new Set(targets.flatMap(({problem}, i) => (
			problem && pairs.some(pair => pair[i]) ? [problem] : []
		)))];
		const issueId = (i: number) => `${idPrefix}-issue-${field}-${i}`;
		function side(i: 0 | 1) {
			const target = targets[i];
			const description = `${idPrefix}-${field}-${i}`;
			const issue = issues.indexOf(target.problem);
			const checked = pairs.every(pair => pair[i]);
			const mixed = !checked && pairs.some(pair => pair[i]);
			// Joins and leaves can disagree. Keep each event's other destination intact.
			function change(on: boolean) {
				save(values.map((value, index) => {
					const next: Pair = [...pairs[index]];
					next[i] = on;
					return update(value, saved[index], next, separate);
				}));
			}
			return <label className="cr-destination" data-maintenance={i === 1 || undefined}
				data-empty={target.empty || undefined}>
				<input type="checkbox" aria-label={`${label} · ${target.name}`}
					aria-describedby={issue < 0 ? description : `${description} ${issueId(issue)}`}
					checked={checked} disabled={!canWriteController || locked?.[i]}
					ref={node => { if (node) { node.indeterminate = mixed; } }}
					onChange={e => change(e.currentTarget.checked)} />
				<span>{target.name}<small id={description}>{target.label}</small></span>
			</label>;
		}
		return <div key={field} className="cr-notice">
			<div>
				<div className="cr-notice-events">
					{editor(event, joint ? "Player joins" : label)}
					{joint && editor("LEAVE", "Player leaves")}
				</div>
				{joint && <label className="cr-transfer-option">
					<Switch size="small" aria-label="Detect transfers and reconnects" disabled={!canWriteController}
						checked={get(null, DETECT_TRANSFERS) !== false}
						onChange={enabled => settings.set(null, DETECT_TRANSFERS, enabled)} />
					Detect transfers and reconnects
				</label>}
				{note && <div className="cr-muted">{note}</div>}
				{issues.map((issue, i) => <div className="cr-muted" key={issue} id={issueId(i)}>{issue}</div>)}
			</div>
			<div role="group" aria-label={label} className="cr-destinations">
				{side(0)}{separate && side(1)}
			</div>
		</div>;
	}

	function notice(item: typeof builtIns[number]) {
		const paired = item === NOTICES.JOIN;
		const fields = paired ? [item, NOTICES.LEAVE] : [item];
		const read = (getValue: RelaySettings["get"]) => fields.map(f => ({
			enabled: getValue(null, f.field) === true, maintenance: getValue(null, f.maintenanceField) === true,
			both: getValue(null, f.bothField) === true,
		}));
		const info = {field: item.field, label: paired ? "Player joins and leaves" : item.label,
			event: templateKind(item.templateField)!};
		return row(info, read(get), read(savedOf), next => setMany(null, Object.fromEntries(fields.flatMap((f, i) => [
			[f.field, next[i].enabled], [f.maintenanceField, next[i].maintenance], [f.bothField, Boolean(next[i].both)],
		]))));
	}

	function plugin({key, label, initial}: PluginTemplateNotice) {
		const before = standing[key] ?? disabled;
		const {[key]: _previous, ...others} = preferences;
		const save = (value?: Choice) => settings.set(null, PLUGIN_NOTIFICATIONS,
			JSON.stringify(choices(value ? {...others, [key]: value} : others)));
		const noPlace = full && !usesPlace(key);
		const waits = !preferences[key] && initial?.enabled && !current[key].enabled;
		let note = waits ? <>
			For moderators. Starts once maintenance has its own channel.{" "}
			<Button type="link" size="small" className="cr-inline-link" aria-label={`Keep ${label} off`}
				disabled={!canWriteController} onClick={() => save(disabled)}>Keep off</Button>
		</> : undefined;
		const value = current[key] ?? disabled;
		let locked: Pair | undefined;
		if (noPlace) {
			// Only an inherited default and Off fit without another saved entry.
			const [regular, maintenance] = destinations(original[key] ? disabled : before, separate);
			locked = [!regular || maintenance, !maintenance || regular];
			if (regular && maintenance) {
				note = <Button type="link" size="small" className="cr-inline-link" disabled={!canWriteController}
					onClick={() => save(value.enabled ? disabled : undefined)}>
					{value.enabled ? "Turn off both" : "Restore both"}
				</Button>;
			}
		}
		return row({field: key, label, event: key, note, locked}, [value], [before], ([next]) => {
			// Going back to what applied before is no change. An Off is, when the default would turn the event on.
			const same = sameChoice(next, before) && (next.enabled || !initial?.enabled || original[key]);
			// A single channel hides the route, so On can only mean the default when there is no place to save another.
			if (same || (noPlace && !separate && next.enabled && before.enabled)) { return save(original[key]); }
			if (!noPlace) { return save(next); }
			// Without a place, a default can only be turned off, and its route is not remembered.
			if (!next.enabled) { save(disabled); }
		});
	}

	return <section className="cr-panel cr-notices" data-single={!separate}>
		<div className="cr-notice-heading">
			<div>
				<h3><BellOutlined />Notifications</h3>
				<div className="cr-muted">
					Message wording and previews are in{" "}
					<Button type="link" size="small" className="cr-inline-link"
						onClick={() => openTemplates("")}>Templates</Button>.
				</div>
			</div>
			<div className="cr-channel-title">
				{separate ? "Discord text channels" : "Discord text channel"}
				<ChannelAccessHint separate={separate} />
			</div>
		</div>
		<div>{builtIns.map(notice)}</div>
		{full && events.some(({key}) => !usesPlace(key)) && <Typography.Paragraph type="warning" role="alert">
			{MAX_PLUGIN_NOTICES} saved plugin notifications. Turn off a regular-only event or remove
			unused entries with the CLI before adding another.
		</Typography.Paragraph>}
		{[...new Set(events.map(event => event.owner))].sort().map(owner => {
			const notices = events.filter(event => event.owner === owner);
			const dirty = notices.some(({key}) => {
				const draft = preferences[key];
				const saved = original[key];
				return draft && saved ? !sameChoice(draft, saved) : draft !== saved;
			});
			return <PluginGroup key={owner} name={owner.replaceAll("_", " ")} dirty={dirty}>
				{notices.map(plugin)}
			</PluginGroup>;
		})}
	</section>;
}
