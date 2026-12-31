import {descriptor} from "../lib/events/catalog.js";
import {useContext, useLayoutEffect, useRef, useState} from "react";
import {ControlContext} from "@clusterio/web_ui";
import {Button, Modal, Select, Typography, message} from "antd";
import {SendOutlined} from "@ant-design/icons";
import {
	LayeredTestRequest, type TestKind, type ChannelPlace, type ImageExport, type PluginTemplateNotice,
	type SharedVariable,
} from "../index.js";
import {validateTemplate, validateTemplateOverride} from "../lib/messages.js";
import type {TemplateKind} from "../lib/templates.js";
import type {PingMode} from "../lib/pings.js";
import {sameServer} from "../lib/channels.js";
import {sampleRoute, testEvents, usesMaintenance} from "../lib/samples.js";
import {INSTANCE_CHANNEL, INSTANCE_MAINTENANCE} from "../lib/settings.js";
import {useLookups} from "./DiscordLookupContext.js";
import {useLookup} from "./SelectById.js";
import type {RelaySettings} from "./useRelaySettings.js";
import type {Row} from "./useChannelRouting.js";

export interface PreviewProps {
	templates: Record<TemplateKind, string | null>;
	events: PluginTemplateNotice[];
	/** What plugins offer to every template. */
	variables: SharedVariable[];
	pluginOverrides?: import("../lib/pluginTemplates.js").PluginTemplates;
	pingMode: PingMode;
	pingMaps: boolean;
	atlasShare: boolean | null | undefined;
	images?: ImageExport | null;
	rows: Row[];
	savedOf: RelaySettings["savedOf"];
	connected: boolean;
	tokenChanged: boolean;
	allowed: boolean;
}

export interface TestProps extends PreviewProps {
	event: TemplateKind;
	shared?: boolean;
	template: string;
	invalid: boolean;
}

/** Only a deliberate test needs a real route. Opening the dialog never posts to Discord. */
export function TestDialog(props: TestProps) {
	if (!props.allowed || (!props.shared && !testEvents.some(item => item.value === props.event))) { return null; }
	return <TestButton {...props} />;
}

function TestButton(props: TestProps) {
	const [open, setOpen] = useState(false);
	const waiting = !props.connected || props.tokenChanged;
	return <>
		<Button icon={<SendOutlined />} disabled={props.invalid || waiting}
			title={waiting ? "Needs the saved bot connection. Check the bot in Settings." : undefined}
			onClick={() => setOpen(true)}>Send test…</Button>
		{open && <TestForm {...props} close={() => setOpen(false)} />}
	</>;
}

function usePlace(channel: string | null): ChannelPlace | null {
	const {channels} = useLookups();
	const check = useLookup(channels, channel);
	return check?.state === "answered" && check.result.verdict === "ok" ? check.result.place : null;
}

function TestForm(props: TestProps & {close: () => void}) {
	const {rows, savedOf, template, connected, tokenChanged, close} = props;
	const control = useContext(ControlContext);
	const {channels} = useLookups();
	const [sending, setSending] = useState(false);
	// Once the form closes we can report the outcome, but cannot assume access to the destination.
	const pending = useRef(false);
	useLayoutEffect(() => () => { pending.current = false; }, [channels]);
	const [kind, setKind] = useState<TestKind>(() => (
		testEvents.find(item => item.value === props.event)?.value ?? testEvents[0].value
	));
	const [key, setKey] = useState(() => rows.find(row => row.owner !== null)?.key ?? rows[0]?.key);
	const host = descriptor(kind).sourceKind === "host";
	const selected = rows.find(row => (host ? row.owner === null : row.key === key));
	const owner = selected?.owner ?? null;
	const route = selected && sampleRoute(kind, field => savedOf(null, field), owner === null ? undefined : {
		id: owner, name: selected.name, running: false,
		channel: savedOf(owner, INSTANCE_CHANNEL),
		maintenance: savedOf(owner, INSTANCE_MAINTENANCE),
	});
	const chat = usePlace(route?.chat ?? null);
	const second = usePlace(route?.maintenance ?? null);
	const place = route?.maintenance ? second : chat;
	const reason = () => {
		if (props.invalid) { return "Correct the message template before testing."; }
		if (!selected) { return "Choose an available route."; }
		if (!connected || tokenChanged) { return "Wait for the saved bot connection before testing."; }
		if (!route) {
			return usesMaintenance(kind, field => savedOf(null, field))
				? "No saved maintenance route for this event." : "No saved chat channel for this event.";
		}
		if (route.both && !route.chat) { return "Both saved channels are required for this test."; }
		if (!sameServer(route.chat ? chat?.guildId : String(route.server), place?.guildId)) {
			return "Couldn’t verify the saved channel.";
		}
		return null;
	};
	const blocked = reason();
	const send = async () => {
		if (blocked || !route || !place || sending) { return; }
		pending.current = true;
		setSending(true);
		const own = validateTemplateOverride(props.shared ? null : props.templates[kind], kind);
		const layout = validateTemplate(template).effective;
		try {
			await control.send(new LayeredTestRequest(
				kind, owner, route.chat, route.maintenance, place.guildId,
				own.text || layout, route.both, own.text ? true : undefined,
				own.text && own.wrapped ? layout : undefined,
			));
			if (!pending.current) { message.success("Test sent"); return; }
			close();
			message.success(route.both
				? "Test sent to both channels" : `Test sent to ${place.guildName} / #${place.channelName}`);
		} catch (err) {
			if (!pending.current) { message.error("Test failed. Check Discord before retrying."); return; }
			if (route.chat) { void channels.refresh(route.chat); }
			if (route.maintenance) { void channels.refresh(route.maintenance); }
			message.error(err instanceof Error ? err.message : "Check Discord before retrying.");
		} finally {
			pending.current = false;
			setSending(false);
		}
	};
	const action = () => {
		if (blocked || !place) { return "Send"; }
		return route?.both ? "Send to both" : `Send to #${place.channelName}`;
	};
	return <Modal open title="Send test" width={440}
		onCancel={() => { if (!sending) { close(); } }} onOk={send}
		okText={action()}
		okButtonProps={{disabled: Boolean(blocked), className: "cr-send-test", title: place?.guildName}}
		cancelButtonProps={{disabled: sending}}
		confirmLoading={sending}>
		<div className="cr-dialog">
			{props.shared && <span>Testing the shared layout with the original event message.</span>}
			<div className="cr-field">
				<label htmlFor="cr-test-event">Event</label>
				<Select id="cr-test-event" value={kind} disabled={sending} onChange={setKind}
					options={testEvents} />
			</div>
			{!host && <div className="cr-field">
				<label htmlFor="cr-test-route">Use saved routing for</label>
				<Select id="cr-test-route" value={selected?.key} disabled={sending} onChange={setKey}
					options={rows.map(row => ({value: row.key, label: row.name}))} />
			</div>}
			{route?.both && !blocked && <span>#{chat?.channelName} and #{second?.channelName}</span>}
			{blocked && <Typography.Text type="warning">{blocked}</Typography.Text>}
		</div>
	</Modal>;
}
