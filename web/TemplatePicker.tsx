import {useEffect, useId, useLayoutEffect, useRef, useState} from "react";
import {
	CheckCircleFilled, CloudServerOutlined, DatabaseOutlined, ExperimentOutlined, ExportOutlined,
	LoadingOutlined, LogoutOutlined, WarningFilled,
	MessageOutlined, MinusCircleOutlined, ReconciliationOutlined, ReloadOutlined, RocketOutlined,
	SaveOutlined, SearchOutlined, SwapOutlined, TrophyOutlined, UserAddOutlined, UserDeleteOutlined,
} from "@ant-design/icons";
import {Button, Input, Tooltip} from "antd";
import {catalog, descriptor} from "../lib/events/catalog.js";
import {pickerFields, TEMPLATE_KINDS, TEMPLATES, type TemplateKind} from "../lib/templates.js";
import {PING_COORDINATES, PING_MAPS, TEMPLATE, keyOf} from "../lib/settings.js";
import {PLUGIN_TEMPLATES, storedTemplates, variableName} from "../lib/pluginTemplates.js";
import {PluginGroup} from "./PluginGroup.js";
import type {RelaySettings} from "./useRelaySettings.js";
import type {PreviewProps} from "./TestDialog.js";
import type {TemplateStatus} from "./useTemplateStatus.js";

const groups = ["", "Players", "Game events", "Maintenance"];
const icons: Record<string, typeof MessageOutlined> = {
	message: MessageOutlined, add: UserAddOutlined, remove: UserDeleteOutlined, swap: SwapOutlined,
	reload: ReloadOutlined, logout: LogoutOutlined, minus: MinusCircleOutlined, trophy: TrophyOutlined,
	rocket: RocketOutlined, experiment: ExperimentOutlined, database: DatabaseOutlined,
	cloud: CloudServerOutlined, save: SaveOutlined,
};

export interface EditorItem {
	id: string;
	label: string;
	group: string;
	custom: boolean;
	dirty: boolean;
	/** Whether its message has an edit. Player chat is also dirty when only the pings changed. */
	edited: boolean;
	saved?: boolean;
	fields: readonly string[];
	kind?: TemplateKind;
	plugin?: PreviewProps["events"][number];
}

export function editorItems(settings: RelaySettings, preview: PreviewProps): EditorItem[] {
	const changed = (field: string) => settings.edits.has(keyOf(null, field));
	const plugins = preview.pluginOverrides ?? {};
	const original = storedTemplates(settings.savedOf(null, PLUGIN_TEMPLATES));
	const registered = new Map(preview.events.map(event => [event.key, event]));
	const items: EditorItem[] = [{
		id: "", label: "Shared layout", group: "", custom: false, dirty: changed(TEMPLATE), edited: changed(TEMPLATE),
		fields: [],
	}];
	for (const kind of TEMPLATE_KINDS) {
		const item = TEMPLATES[kind];
		items.push({
			id: kind, kind, label: item.label, group: descriptor(kind).group,
			fields: pickerFields(kind), custom: Boolean(preview.templates[kind]),
			edited: changed(item.field), saved: Boolean(settings.savedOf(null, item.field)),
			dirty: changed(item.field) || (descriptor(kind).binding.type === "chat"
				&& (changed(PING_COORDINATES) || changed(PING_MAPS))),
		});
	}
	items.sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group));
	const available = [...new Set([...registered.keys(), ...Object.keys(plugins), ...Object.keys(original)])];
	for (const key of available.sort()) {
		const plugin = registered.get(key);
		const edited = plugins[key]?.override !== original[key]?.override
			|| plugins[key]?.schema !== original[key]?.schema;
		items.push({
			id: key, plugin, label: plugin?.label ?? key, group: plugin?.owner.replaceAll("_", " ") ?? "Unavailable",
			custom: Boolean(plugins[key]), fields: Object.keys(plugin?.fields ?? {}).map(variableName),
			dirty: edited, edited, saved: Boolean(original[key]),
		});
	}
	return items;
}

export function TemplateIcon({id}: {id: string}) {
	const Icon = id ? icons[catalog.registry.describe(id)?.icon ?? ""] ?? ExportOutlined : ReconciliationOutlined;
	return <Icon />;
}

function StatusIcon({icon}: TemplateStatus) {
	const Icon = {on: CheckCircleFilled, warning: WarningFilled, checking: LoadingOutlined, off: null}[icon];
	return <span className="cr-template-status" data-status={icon} aria-hidden="true">{Icon && <Icon />}</span>;
}

export function TemplatePicker({items, current, choose, statuses}: {
	items: EditorItem[], current: EditorItem, choose: (key: string) => void,
	statuses: ReadonlyMap<string, TemplateStatus>,
}) {
	const [query, setQuery] = useState("");
	const [tip, setTip] = useState<string>();
	const sidebar = useRef<HTMLElement>(null);
	const selected = statuses.get(current.id);
	const summaryId = useId();
	// Hover can open a hint while keyboard focus is still in the editor.
	useEffect(() => {
		if (tip === undefined) { return; }
		const dismiss = (event: KeyboardEvent) => {
			if (event.key === "Escape") { setTip(undefined); }
		};
		document.addEventListener("keydown", dismiss);
		return () => document.removeEventListener("keydown", dismiss);
	}, [tip]);
	const search = query.toLowerCase().trim().replace(/[{}]/g, "");
	const matches = items.filter(item => [
		item.label, item.group, ...item.fields, item.custom ? "custom" : "",
	].join(" ").toLowerCase().includes(search));
	// Navigation can finish after the click. Until it does, the search is
	// keeping the focused result visible inside its group.
	useEffect(() => setQuery(""), [current.id]);
	// Restoring the full list can push the keyboard selection below the viewport.
	useLayoutEffect(() => {
		if (!query) {
			sidebar.current?.querySelector("[aria-current]:focus-visible")?.scrollIntoView({block: "nearest"});
		}
	}, [query]);
	const pick = (key: string) => {
		if (key === current.id) { setQuery(""); }
		choose(key);
	};
	return <>
		<aside className="cr-panel cr-template-picker" ref={sidebar}>
			<Input type="search" allowClear placeholder="Search templates" aria-label="Search templates"
				prefix={<SearchOutlined />} value={query} onChange={e => setQuery(e.target.value)}
				onPressEnter={() => { if (matches.length === 1) { pick(matches[0].id); } }} />
			{!matches.length && <p className="cr-muted">No templates found.{" "}
				<Button className="cr-inline-link" type="link" onClick={() => setQuery("")}>Clear search</Button></p>}
			{[...new Set(matches.map(item => item.group))].map(group => {
				const entries = matches.filter(item => group === item.group);
				const buttons = entries.map(({id, label, dirty, custom}) => {
					const status = statuses.get(id);
					const hint = [status?.description, dirty ? "Unsaved change" : custom && "Custom"]
						.filter(Boolean).join(" · ");
					return <Tooltip key={id} placement="right" trigger={["hover", "focus"]} title={hint}
						open={tip === id} onOpenChange={open => {
							if (open) { setTip(id); return; }
							setTip(previous => (previous === id ? undefined : previous));
						}}>
						<div className={status && "cr-template-entry"}>
							<button type="button" aria-label={label} aria-current={current.id === id || undefined}
								aria-description={hint || undefined} onClick={() => pick(id)}>
								{status && <StatusIcon {...status} />}
								<TemplateIcon id={id} />{label}
								{dirty && <span className="cr-template-dot" title="Unsaved change" />}
								{!dirty && custom && <span className="cr-template-custom">Custom</span>}
							</button>
						</div>
					</Tooltip>;
				});
				if (!entries[0].plugin) {
					return <div key={group}>{group && <h4>{group}</h4>}{buttons}</div>;
				}
				const active = current.group === group ? current.id : undefined;
				return <PluginGroup key={group} name={group}
					reveal={search || active} dirty={entries.some(item => item.dirty)}>
					{buttons}
				</PluginGroup>;
			})}
		</aside>
		<select aria-label="Choose a template" className="cr-template-compact" value={current.id}
			aria-describedby={selected && summaryId}
			onChange={e => pick(e.target.value)}>
			{items.map(({id, label, dirty, custom, plugin}) => (
				<option key={id} value={id}>
					{label}{plugin && ` · ${plugin.owner}`}{statuses.has(id) && ` · ${statuses.get(id)!.label}`}
					{dirty && " •"}{!dirty && custom && " · Custom"}
				</option>
			))}
		</select>
		{selected && <div id={summaryId} className="cr-template-summary">
			<StatusIcon {...selected} />{selected.description}
		</div>}
	</>;
}
