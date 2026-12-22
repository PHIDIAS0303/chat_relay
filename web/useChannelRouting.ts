import {useState} from "react";
import {NOTICES, NOTICE_KINDS} from "../index.js";
import {channelSelection, OFF_CHOICE, type Selection} from "../lib/places.js";
import {
	DEFAULT_SERVER, DEFAULT_CHANNEL, DEFAULT_MAINTENANCE, INSTANCE_CHANNEL, INSTANCE_MAINTENANCE, SEPARATE_MAINTENANCE,
	type Owner, type Value,
} from "../lib/settings.js";
import type {RelaySettings} from "./useRelaySettings.js";

export interface Row {
	key: string;
	owner: Owner;
	name: string;
	unread?: boolean;
}

export interface ChannelRow extends Row {
	cells: ChannelCellProps;
}

export interface ChannelCellProps {
	maintenance?: {
		selection: Selection;
		needed: boolean;
		onChange: (value: string | null) => void;
	};
	shared: boolean;
	defaultServer: string | null;
	clearChannel(server: string | null): void;
	name: string;
	disabled?: boolean;
	selection: Selection;
	/** A dropdown was chosen in: the setting that makes, and the server the row is now under. */
	onChoose: (value: string | null, server: string | null, changedServer?: boolean) => void;
}

interface RoutingPermissions {
	pluginMaintenance?: boolean;
	canReadController: boolean;
	canWriteController: boolean;
	canWriteInstances: boolean;
}

/** The default server persists independently. A different instance server still needs its own channel. */
export function useChannelRouting(settings: RelaySettings, rows: Row[], permissions: RoutingPermissions) {
	const {canReadController, canWriteController, canWriteInstances} = permissions;
	const {get, text, set, setMany} = settings;
	const [picked, setPicked] = useState<ReadonlyMap<string, string>>(new Map());

	const mayEdit = (owner: Owner) => (owner === null ? canWriteController : canWriteInstances);
	const defaultServer = canReadController ? text(null, DEFAULT_SERVER) : null;
	const fallback = canReadController ? text(null, DEFAULT_CHANNEL) : undefined;
	const separate = get(null, SEPARATE_MAINTENANCE) === true;
	const maintenanceNeeded = (host: boolean) => NOTICE_KINDS.some(kind => {
		const {field, maintenanceField} = NOTICES[kind];
		return (kind === "HOST") === host && get(null, field) && get(null, maintenanceField);
	});
	const hostMaintenance = maintenanceNeeded(true);
	const instanceMaintenance = maintenanceNeeded(false) || Boolean(permissions.pluginMaintenance);

	const pick = (row: Row, server: string | null) => setPicked((before) => {
		const next = new Map(before);
		if (server === null) {
			next.delete(row.key);
		} else {
			next.set(row.key, server);
		}
		return next;
	});
	const channelRows: ChannelRow[] = rows.map(row => {
		const {owner, unread, name, key} = row;
		const shared = owner === null;
		const chat = shared ? DEFAULT_CHANNEL : INSTANCE_CHANNEL;
		const maintenance = shared ? DEFAULT_MAINTENANCE : INSTANCE_MAINTENANCE;
		const current = text(owner, maintenance);
		const cells: ChannelCellProps = {
			defaultServer,
			clearChannel: server => {
				setMany(owner, shared ? {[chat]: null, [DEFAULT_SERVER]: server} : {[chat]: null});
				pick(row, null);
			},
			selection: channelSelection(text(owner, chat), shared || unread ? null : fallback, picked.get(key) ?? null),
			name, shared, disabled: !mayEdit(owner) || Boolean(unread),
			maintenance: separate ? {
				selection: channelSelection(current, shared || unread ? null : text(null, DEFAULT_MAINTENANCE), null),
				needed: shared ? hostMaintenance : instanceMaintenance,
				onChange: value => set(owner, maintenance, value),
			} : undefined,
			onChoose: (value, server, changedServer) => {
				const fields: Record<string, Value> = {[chat]: value};
				if (shared) { fields[DEFAULT_SERVER] = value ? null : server; }
				// Selecting a server to recover a cleared, unreachable default must keep
				// the maintenance ID. Runtime still verifies its server before delivery.
				const recovering = shared && !fallback && !defaultServer && server && !value;
				if (!recovering && (changedServer || !value || value === OFF_CHOICE || value === current)) {
					fields[maintenance] = null;
				}
				setMany(owner, fields);
				pick(row, shared && !value ? null : server);
			},
		};
		return {...row, cells};
	});

	return {channelRows, separate, resetPicks: () => setPicked(new Map())};
}
