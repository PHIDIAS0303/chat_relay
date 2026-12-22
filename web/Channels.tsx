import {Link} from "@clusterio/web_ui";
import {BranchesOutlined, UndoOutlined} from "@ant-design/icons";
import {Button, Radio, Typography} from "antd";
import {ChannelCells} from "./ChannelInput.js";
import type {ChannelRow} from "./useChannelRouting.js";

const {Text} = Typography;

interface ChannelsProps {
	rows: ChannelRow[];
	onRetry: () => void;
	separate: boolean;
	onSeparate?: (enabled: boolean) => void;
}

const captions = {
	unset: "No channel",
	incomplete: "Choose a channel",
	unknown: "Inherited",
	inherited: "Inherited",
	invalid: "Invalid channel",
	off: "Off",
	channel: "Custom",
};

export function Channels({rows, onRetry, separate, onSeparate}: ChannelsProps) {
	return <section className="cr-panel cr-routing">
		<div className="cr-routing-heading cr-between">
			<h3><BranchesOutlined />Channel routing</h3>
			{rows.some(row => row.owner === null) && <Radio.Group
				aria-label="Notification routing"
				value={separate}
				disabled={!onSeparate}
				onChange={event => onSeparate?.(event.target.value)}
			>
				<Radio value={false}>Single channel</Radio>
				<Radio value={true}>Separate maintenance channel</Radio>
			</Radio.Group>}
		</div>
		<table aria-label="Channel routing">
			<thead><tr>
				<th>Instance</th><th>Discord server</th><th>Channel</th>
				{separate && <th>Maintenance channel</th>}
			</tr></thead>
			<tbody>
				{rows.map(row => {
					const props = row.cells;
					const {shared, selection} = props;
					const route = selection.assignment;
					const caption = shared && route === "channel" ? "Shared" : captions[route];
					const canReset = !props.disabled && (selection.setting.kind !== "unset"
						|| selection.picked !== null || Boolean(shared && props.defaultServer)
						|| Boolean(props.maintenance && props.maintenance.selection.setting.kind !== "unset"));
					return <tr key={row.key} className={shared ? "cr-default" : undefined}>
						<th scope="row">
							{shared ? row.name : <Link to={`/instances/${row.owner}/view`}>{row.name}</Link>}
							{!row.unread && <div className="cr-caption">
								{canReset ? <Button type="link" size="small" className="cr-inline-link"
									icon={<UndoOutlined />}
									aria-label={shared ? "Clear default channel" : `Reset ${row.name} to default`}
									onClick={() => props.onChoose(null, null)}
								>{shared ? "Clear" : "Reset to default"}</Button> : caption}
							</div>}
						</th>
						{row.unread ? <td colSpan={separate ? 3 : 2}>
							<Text type="danger">Couldn’t read settings. </Text>
							<Button type="link" size="small" className="cr-inline-link" onClick={onRetry}>
								Try again
							</Button>
						</td> : <ChannelCells {...props} />}
					</tr>;
				})}
			</tbody>
		</table>
		{rows.length === 0 && <p className="cr-muted">No instances to configure.</p>}
	</section>;
}
