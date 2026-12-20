import {createContext, useEffect, useState} from "react";
import {ControllerConfigGetRequest, ControllerConfigSetRequest, InstanceConfigGetRequest} from "./config.js";
import {
	PlanIconSyncRequest, ApplyIconSyncRequest, IconJobRequest, IconThumbnailsRequest, IconPacksRequest,
	PackIconDoctorRequest,
	AchievementPreviewRequest, BotStatus, BotStatusRequest, ChannelCheckResult, CheckChannelRequest, DEFAULT_TEMPLATE,
	CheckInviteRequest, ImageExportRequest, InviteCheckResult, ListChannelsRequest, ListServersRequest, NOTICES,
} from "../index";
import * as fields from "../lib/settings";
import fixture from "../test/fixtures/chat-relay-v1.json";

const server = {id: "100000000000000001", name: "Solar", icon: null};
const chat = {id: "100000000000000002", name: "chat", category: null};
const maintenance = {id: "100000000000000003", name: "operations", category: null};
const second = {id: "100000000000000004", name: "outpost", category: null};
const channels = [
	chat, maintenance, second,
	{id: "100000000000000006", name: "lounge", category: null, kind: "voice"},
	{id: "100000000000000007", name: "news", category: null, kind: "announcement"},
	{id: "100000000000000008", name: "events", category: null, kind: "stage"},
];
const remote = {id: "200000000000000001", name: "Lunar", icon: null};
const lunarChat = {id: "200000000000000002", name: "lunar-chat", category: null};
const lunarOps = {id: "200000000000000003", name: "lunar-ops", category: null};
const remoteChannels = [lunarChat, lunarOps];
const instances = new Map([[1, {id: 1, name: "Dev One"}], [2, {id: 2, name: "Dev Two"}]]);
const config = {
	[fields.DEFAULT_CHANNEL]: chat.id,
	[fields.TEMPLATE]: DEFAULT_TEMPLATE,
	[fields.DEFAULT_MAINTENANCE]: maintenance.id,
	[fields.SEPARATE_MAINTENANCE]: true,
};
for (const item of Object.values(NOTICES)) {
	config[item.field] = item.enabled;
	config[item.maintenanceField] = item.maintenance;
}

const outage = new URLSearchParams(location.search).get("outage");
if (outage === "no-instances") { instances.clear(); }
if (outage === "partial") { config["chat_relay.show_research_icons"] = false; }
if (outage === "badged") { config["chat_relay.show_quality_badges"] = false; }
if (outage === "legacy-prefix") { config[fields.GAME_PREFIX] = "[Our Discord]"; }
if (outage === "mixed") {
	config[NOTICES.LEAVE.field] = false;
	config[NOTICES.JOIN.maintenanceField] = true;
}
const pack = {id: 7, exportManifest: {assets: {metadata: "metadata.json", spritesheet: "spritesheet.png"}}};
export const useDefaultModPack = () => pack;
export const useModPacks = () => [new Map([[pack.id, pack]])];
// A single pixel keeps game artwork out of the repository.
const tile = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
function imageExport() {
	if (outage === "artwork") { throw new Error("Older controller"); }
	if (outage === "exported" || outage === "item-only") {
		const ironPlateIcon = fixture.icons.find(icon => icon.name === "iron-plate").png;
		if (outage === "item-only") { return {pack: "Space", achievements: 0, research: 0, ironPlateIcon}; }
		return {
			pack: "Space", achievements: 20, research: 303, achievementIcon: tile, researchIcon: tile, ironPlateIcon,
		};
	}
	if (outage === "partial") { return {pack: "Space", achievements: 0, research: 303, researchIcon: tile}; }
	return {achievements: 0, research: 0};
}

const checks = new Map();
function channelCheck(id) {
	const guild = remoteChannels.some(item => item.id === id) ? remote : server;
	const channel = [...channels, ...remoteChannels].find(item => item.id === id);
	const count = (checks.get(id) ?? 0) + 1;
	checks.set(id, count);
	if (outage === channel.name && count === 2) {
		return new ChannelCheckResult("refused", "no access", null, ["Missing View Channel"], null);
	}
	return new ChannelCheckResult("ok", null, null, [], {
		channelName: channel.name, kind: channel.kind, guildId: guild.id, guildName: guild.name, guildIcon: null,
	});
}

let failServers = outage === "lists";
let failChannels = outage === "lists";
let pendingStatus;
let bot = new BotStatus("connected", "FactoBot", true, server.id);
let statusChecks = 0;
const graphics = outage === "graphics" || outage === "expired-graphics";
const revision = graphics ? `graphics:${fixture.fingerprint}` : "export";
function iconReport(request) {
	if (outage === "broken-pack" && request.packId === 7) { throw new Error("Unreadable export"); }
	const destination = [server, remote].find(s => s.id === request.serverId);
	if (request.serverId && !destination) { throw new Error("Unknown server"); }
	if (destination && outage === "missing-server") { throw new Error("Unavailable"); }
	const guild = destination && {
		id: destination.id, name: destination.name, capacity: 50, canCreate: outage !== "cannot-create",
	};
	const rows = [
		["iron-plate", "Iron plate"], ["processing-unit", "Processing unit"],
		["nauvis", "Nauvis"],
	];
	const category = id => ({nauvis: "space-location"}[id] ?? "item");
	if (outage === "mixed-icons") {
		rows.push(["copper-plate", "Copper plate", "changed"], ["wire", "Wire", "missing"],
			["belt", "Belt", "unchanged"], ["broken", "Broken", "unavailable"],
			["removed", "Removed", "unused"], ["foreign", "Foreign", "new", true]);
	}
	if (outage === "synced" || outage === "badged") {
		for (const row of rows) { if (category(row[0]) === "item") { row[2] = "unchanged"; } }
	}
	if (outage === "badged") {
		rows.push(["iron-plate", "Iron plate", "unchanged", false, "legendary"]);
		rows.push(["processing-unit", "Processing unit", "missing", false, "legendary"]);
	}
	if (graphics) {
		rows[1] = ["plate-alias", "Plate alias"];
		for (let n = 0; n < 120; n++) { rows.push([`sample-${n}`, `Sample ${n}`]); }
	}
	const coord = graphics ? {} : {x: 0, y: 0};
	return {
		applicationId: server.id, packName: `Pack ${request.packId}`,
		sheet: outage === "sheet" ? `spritesheet.${"b".repeat(40)}.png` : null,
		packId: request.packId, revision, checkedAt: Date.UTC(2026, 11, 9, 8, 5), steps: [],
		qualities: [{id: "legendary", label: "Legendary", ...coord}],
		usable: rows.length, unique: rows.length, server: guild, remaining: guild ? 32 : 2000, counts: {unchanged: 0},
		rows: rows.map(([id, label, state = "new", conflict = false, quality]) => ({
			id, label, category: category(id), state, conflict, quality, ...coord,
		})),
	};
}

function iconPlan(request) {
	window.iconPack = request.packId;
	window.review = request.selection;
	window.destination = request.serverId;
	const remaining = request.serverId ? 32 : 2000;
	return {
		serverId: outage === "other-server" ? remote.id : request.serverId,
		serverName: [server, remote].find(s => s.id === request.serverId)?.name,
		id: "review", applicationId: server.id, packId: request.packId, expires: Date.now() + 300000,
		revision: outage === "stale" ? "replacement" : revision,
		creates: request.selection.length, remaining: outage === "capacity" ? 1 : remaining,
		rows: (outage === "mismatch" ? [] : request.selection).map(row => ({...row, action: "create"})),
	};
}

function iconResponse(request) {
	if (request instanceof ImageExportRequest) { return imageExport(); }
	if (request instanceof IconPacksRequest) {
		window.packReads = (window.packReads ?? 0) + 1;
		if (outage === "no-packs" && window.packReads === 1) { return []; }
		const sources = [{id: 7, name: "Pack 7"}];
		if (outage === "multiple-packs" || outage === "broken-pack") {
			sources.push({id: 12, name: "Pack 12"});
		}
		return sources;
	}
	if (request instanceof IconThumbnailsRequest) {
		(window.thumbnails ??= []).push(request);
		if (outage === "expired-graphics" && window.thumbnails.length === 1) { throw new Error("Export changed"); }
		return request.selection.map(({id, quality}) => (
			fixture.icons.find(icon => icon.name === (quality ?? id))?.png ?? null
		));
	}
	if (request instanceof PackIconDoctorRequest) { return iconReport(request); }
	if (request instanceof PlanIconSyncRequest) { return iconPlan(request); }
	if (request instanceof ApplyIconSyncRequest) {
		window.applied = request.reviewId;
		const running = outage === "progress";
		window.job = {
			serverId: window.destination,
			id: request.reviewId, packId: window.iconPack, total: window.review.length,
			created: running ? 1 : window.review.length, state: running ? "running" : "complete",
		};
		return window.job;
	}
	if (request instanceof IconJobRequest) {
		if (request.cancelId && request.cancelId === window.job?.id) { window.job.state = "cancelled"; }
		return {job: window.job};
	}
}

export const ControlContext = createContext({
	async send(request) {
		const icon = iconResponse(request);
		if (icon) { return icon; }
		if (request instanceof AchievementPreviewRequest) {
			window.previewRequests = (window.previewRequests ?? 0) + 1;
			if (outage === "artwork") { throw new Error("Older controller"); }
			return {icon: window.previewIcon};
		}
		if (request instanceof ControllerConfigGetRequest) { return config; }
		if (request instanceof InstanceConfigGetRequest) {
			if (outage === "move" && request.id === 1) { return {[fields.INSTANCE_MAINTENANCE]: maintenance.id}; }
			return request.id === 2 ? {[fields.INSTANCE_CHANNEL]: second.id} : {};
		}
		if (request instanceof BotStatusRequest) {
			statusChecks += 1;
			if (outage === "rotation" && statusChecks === 2) {
				return new Promise(resolve => { pendingStatus = resolve; });
			}
			return bot;
		}
		if (request instanceof ControllerConfigSetRequest && outage === "rotation" && pendingStatus) {
			// Deliver the obsolete health check after saving, before the next connecting poll.
			window.setTimeout(pendingStatus, 100, bot);
			bot = new BotStatus("connected", "ReplacementBot", true, "100000000000000005");
			return undefined;
		}
		if (request instanceof ControllerConfigSetRequest) {
			window.controllerWrites = request.fields;
			return undefined;
		}
		if (request instanceof CheckInviteRequest) {
			if (request.invite === "expired") {
				return new InviteCheckResult("refused", "Expired", ["Expired"], null, null, null, null);
			}
			return new InviteCheckResult("ok", null, [], null, null, null, null);
		}
		if (request instanceof ListServersRequest) {
			if (failServers) {
				failServers = false;
				throw new Error("Server lookup interrupted");
			}
			return {listed: true, servers: [server, remote]};
		}
		if (request instanceof ListChannelsRequest) {
			if (failChannels) {
				failChannels = false;
				return {listed: false, channels: []};
			}
			return {listed: true, channels: request.server === remote.id ? remoteChannels : channels};
		}
		if (request instanceof CheckChannelRequest) { return channelCheck(request.channel); }
		throw new Error("Unexpected request in dashboard fixture");
	},
});
export const useAccount = () => ({
	hasPermission: permission => !(outage === "reader" && permission === "chat_relay.icons.manage")
		&& !(outage === "app-only" && permission === "chat_relay.server_emojis.manage")
		&& !(outage === "no-instances" && permission === "core.instance.get_config")
		&& !(outage === "no-access" && permission === "core.mod_pack.list"),
});
export function useInstances() {
	const [current, setCurrent] = useState(instances);
	useEffect(() => {
		if (outage !== "startup") { return; }
		const started = () => setCurrent(new Map(instances).set(1, {...instances.get(1), status: "running"}));
		window.addEventListener("game-started", started);
		return () => window.removeEventListener("game-started", started);
	}, []);
	return [current];
}
export const notifyErrorHandler = () => error => { throw error; };
export const PageLayout = ({children}) => <main>{children}</main>;
export const PageHeader = ({title, extra}) => (
	<header style={{display: "flex", flexWrap: "wrap", alignItems: "center", marginBottom: 16}}>
		<h2 style={{margin: 0}}>{title}</h2>
		<div style={{marginLeft: "auto"}}>{extra}</div>
	</header>
);
export const Link = ({to, children}) => <a style={{color: "#79b7ff"}} href={to}>{children}</a>;
