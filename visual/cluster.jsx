import {Link as RouterLink} from "react-router-dom";
import {createContext, useEffect, useState} from "react";
import {
	ControllerConfigGetRequest, ControllerConfigSetRequest, InstanceConfigGetRequest,
} from "./config.js";
import {
	ExternalEmojisRequest, RenameEmojiRequest, RemoveAppIconRequest, RemoveEmojiRequest,
	RemoveServerIconRequest, PlanIconSyncRequest,
	ApplyIconSyncRequest, IconJobRequest, IconThumbnailsRequest, IconPacksRequest,
	PackIconDoctorRequest,
	PluginNoticesRequest, PluginTemplatesRequest, PluginTemplateSourcesRequest, TestNotificationRequest,
	BotStatus, BotStatusRequest, ChannelCheckResult, CheckChannelRequest, CHECK_CHANNEL_PERMISSION, DEFAULT_TEMPLATE,
	CheckInviteRequest, ImageExportRequest, InviteCheckResult, ListChannelsRequest, ListServersRequest, NOTICES,
} from "../index";
import {AtlasShareRequest} from "../lib/pings";
import {ControllerSettingsSaveRequest, InstanceSettingsSaveRequest} from "../lib/settingsMessages";
import {DiscordCommandsRequest, SaveDiscordCommandRequest} from "../lib/commandMessages";
import {FindPeopleRequest, ListRolesRequest} from "../lib/lookupMessages";
import * as fields from "../lib/settings";
import {encodeOverride} from "../lib/templateMode";
import {storedSettings, verifyExpected, verifyRoute} from "../lib/settingsSave";
import fixture from "../test/fixtures/chat-relay-v1.json";

const server = {id: "100000000000000001", name: "Solar", icon: null};
const chat = {id: "100000000000000002", name: "chat", category: null};
const maintenance = {id: "100000000000000003", name: "operations", category: null};
const second = {id: "100000000000000004", name: "outpost", category: null};
const channels = [
	chat, maintenance, second,
	{id: "100000000000000009", name: "Build notes", category: "Threads in #chat", kind: "thread"},
	{id: "100000000000000006", name: "lounge", category: null, kind: "voice"},
	{id: "100000000000000007", name: "news", category: null, kind: "announcement"},
	{id: "100000000000000008", name: "events", category: null, kind: "stage"},
];
const remote = {id: "200000000000000001", name: "Lunar", icon: null};
const lunarChat = {id: "200000000000000002", name: "lunar-chat", category: null};
const lunarOps = {id: "200000000000000003", name: "lunar-ops", category: null};
const remoteChannels = [lunarChat, lunarOps];
const instanceOverrides = new Map([[2, {[fields.INSTANCE_CHANNEL]: second.id}]]);
const instances = new Map([
	[1, {id: 1, name: "Dev One", status: "running"}], [2, {id: 2, name: "Dev Two", status: "stopped"}],
]);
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
let canCheck = !outage?.startsWith("no-channel-check");
window.deniedLookups = 0;
window.setChannelAccess = allowed => {
	canCheck = allowed;
	window.dispatchEvent(new Event("channel-access"));
};
if (outage === "no-channel-check-server") {
	delete config[fields.DEFAULT_CHANNEL];
	config[fields.DEFAULT_SERVER] = server.id;
	config[fields.INVITE] = "welcome";
}
if (outage === "provider-schema") {
	config["chat_relay.plugin_templates"] = JSON.stringify({
		"statistics.session_ended": {
			schema: "built:string,player:string", override: encodeOverride("{player} built {built}", true),
		},
	});
}
if (outage === "late-maintenance-conflict" || outage === "late-both-conflict") {
	instanceOverrides.set(1, {[fields.INSTANCE_MAINTENANCE]: maintenance.id});
}
if (outage === "provider-route-spaces-default") {
	for (const id of instances.keys()) {
		instanceOverrides.set(id, {...instanceOverrides.get(id), [fields.INSTANCE_MAINTENANCE]: "   "});
	}
}
if (/^provider-defaults.*-single$/.test(outage)) { config[fields.SEPARATE_MAINTENANCE] = false; }
if (outage === "provider-full" || outage?.startsWith("provider-defaults-full")) {
	config["chat_relay.plugin_notifications"] = Object.fromEntries(Array.from({length: 256},
		(_, i) => [`former.event_${i}`, {enabled: true, maintenance: false}]));
}
if (outage === "provider-stale") {
	config["chat_relay.plugin_notifications"] = {"former.done": {enabled: true, maintenance: false}};
}
if (outage === "provider-conflict") {
	config["chat_relay.plugin_notifications"] = {"surface_export.export_finished": {enabled: true, maintenance: false}};
}
if (outage === "same-name") { remote.name = server.name; }
if (outage === "no-instances") { instances.clear(); }
if (outage === "no-channel-check-missing") { delete config[fields.DEFAULT_CHANNEL]; }
if (outage === "new-bot") {
	delete config[fields.DEFAULT_CHANNEL];
	delete config[fields.DEFAULT_MAINTENANCE];
	instanceOverrides.clear();
}
if (outage === "partial") { config["chat_relay.show_research_icons"] = false; }
if (outage === "badged") { config["chat_relay.show_quality_badges"] = false; }
if (outage === "invalid-template") { config["chat_relay.player_chat_template"] = "{user}"; }
if (outage === "game-only") { config[fields.TO_GAME] = false; }
if (outage === "legacy-prefix") { config[fields.GAME_PREFIX] = "[Our Discord]"; }
if (outage === "legacy-pings") { config[fields.PING_COORDINATES] = "map-preview"; }
if (outage === "mixed") {
	config[NOTICES.LEAVE.field] = false;
	config[NOTICES.JOIN.maintenanceField] = true;
}
if (outage === "split-presence") { config[NOTICES.LEAVE.maintenanceField] = true; }
if (outage === "leave-both") {
	config[NOTICES.LEAVE.maintenanceField] = true;
	config[NOTICES.LEAVE.bothField] = true;
	instanceOverrides.set(1, {[fields.INSTANCE_MAINTENANCE]: maintenance.id});
}
const pack = {id: 7, updatedAtMs: 1};
export const useDefaultModPack = () => pack;
export const useModPacks = () => [new Map([[pack.id, pack]])];
// A single pixel keeps game artwork out of the repository.
const tile = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
function imageExport() {
	if (outage === "artwork") { throw new Error("Older controller"); }
	if (outage === "native") {
		const canvas = document.createElement("canvas");
		canvas.width = 260;
		canvas.height = 260;
		const ctx = canvas.getContext("2d");
		ctx.fillStyle = "#59b8ec";
		ctx.fillRect(0, 0, 260, 260);
		return {pack: "Space", achievements: 20, research: 303, achievementIcon: tile,
			researchIcon: canvas.toDataURL().split(",")[1]};
	}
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

function checkLookupAccess(request) {
	if (request instanceof CheckChannelRequest) { window.channelChecks = (window.channelChecks ?? 0) + 1; }
	if (!canCheck && request.constructor.permission === CHECK_CHANNEL_PERMISSION) {
		window.deniedLookups += 1;
		throw new Error("Permission denied");
	}
}

function inviteCheck(invite) {
	const place = invite === "welcome" ? {
		guildId: remote.id, guildName: remote.name, guildIcon: null, channelName: "welcome",
	} : null;
	const result = invite === "expired"
		? new InviteCheckResult("refused", "Expired", ["Expired"], null, null, null, null)
		: new InviteCheckResult("ok", null, [], place, null, null, null);
	if (window.holdInvite) {
		return new Promise(resolve => { window.finishInvite = () => resolve(result); });
	}
	return result;
}

const checks = new Map();
function channelCheck(id) {
	const guild = remoteChannels.some(item => item.id === id) ? remote : server;
	const channel = [...channels, ...remoteChannels].find(item => item.id === id);
	const count = (checks.get(id) ?? 0) + 1;
	checks.set(id, count);
	if (outage === "lookup-interrupted" && channel === chat && count === 2) {
		throw new Error("Channel lookup interrupted");
	}
	if (outage === "template-checks" && channel === second && count === 1) {
		return new Promise(resolve => {
			window.finishCheck = () => resolve(new ChannelCheckResult("refused", "no access", null, [], null));
		});
	}
	const missing = outage === "missing-both" && (channel === chat || channel === maintenance);
	if (missing || (outage === "missing-regular" && channel === chat) || (outage === channel.name && count === 2)) {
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
if (outage === "avatars") {
	bot.avatar = "avatar";
	remote.icon = "moon";
}
let statusChecks = 0;
const graphics = outage === "graphics" || outage === "expired-graphics";
const revision = `graphics:${fixture.fingerprint}`;
const guardEvents = [
	["griefing", "Griefing found", true], ["joined", "Joined", false],
].map(([name, label, separate]) => ({
	key: `guard.${name}`, owner: "guard", label, description: "", fields: {}, sample: label,
	initial: {enabled: true, maintenance: separate,
		...separate && /^provider-defaults-full-(single|both)$/.test(outage) && {both: true}},
}));
function previewResponse(request) {
	const command = commandResponse(request);
	if (command !== undefined) { return command; }
	if (request instanceof AtlasShareRequest) { return outage !== "no-atlas"; }
	if (request instanceof PluginNoticesRequest || request instanceof PluginTemplatesRequest
		|| request instanceof PluginTemplateSourcesRequest) {
		if (window.pluginEventsOffline) { throw new Error("Controller unavailable"); }
		const events = outage?.startsWith("provider") ? [{
			key: "surface_export.export_finished", owner: "surface_export", label: "Surface export finished",
			fields: {}, description: "Announce completed exports.",
			sample: "Surface export finished for Nauvis\\_7 \\*ok\\*",
		}, ...outage === "provider-variables" ? [{
			key: "statistics.session_ended", owner: "statistics", label: "Session ended", description: "",
			fields: {player: "Ada", built: "1,250", score: "1,200"}, sample: "Ada built 1,250 (score 1,200)",
			template: "{player} built {built} (score {score})",
		}] : [], ...outage?.startsWith("provider-defaults") ? guardEvents : []] : [];
		if (outage === "platform-arrival") {
			events.push({
				key: "surface_export.platform_transfer_complete", owner: "surface_export",
				label: "Platform Transfer Complete", description: "", sample: "`Odyssey` arrived at Gleba",
				fields: {ship_name: "Odyssey", destination_instance: "Gleba", source_instance: "Nauvis"},
				template: "`{ship_name}` arrived at {destination_instance}",
			});
		}
		if (outage === "provider-schema") {
			events.push({
				key: "statistics.session_ended", owner: "statistics", label: "Session ended", description: "",
				fields: {player: "Ada", built: 12}, sample: "Ada built 12",
				template: window.nextWording ?? "{player} built {built}",
			});
		}
		if (outage === "plugin-clock") {
			events.push({
				key: "statistics.arrived", owner: "statistics", label: "Arrival", description: "",
				fields: {ship: "Odyssey"}, sample: "Odyssey reached Nauvis Hub at 08:05:03",
				template: "{ship} reached {instance_name} at {utctime:T}",
			});
		}
		if (request instanceof PluginNoticesRequest) { return events; }
		const variables = outage?.startsWith("provider-defaults")
			? [{name: "exp_server_list.display_name", example: "display name"}] : [];
		return {events, variables};
	}
	if (request instanceof ImageExportRequest) { return imageExport(); }
	return iconResponse(request);
}

const replacement = "100000000000000005";
const inventoryBot = outage === "changed-bot" ? replacement : server.id;
const serverName = entry => (entry && outage === "changed-server" ? "Solar Two" : entry?.name);
const packName = id => (graphics && id === 7 ? "Space Age 2.0" : `Pack ${id}`);
const synced = new Map();
const saved = new Map();
const key = request => `${request.serverId || "app"}/${request.packId}`;
function freeSlots(request) {
	if (window.fullServer && request.serverId) { return 0; }
	const external = otherEmojis.get(request.serverId ?? "app")?.length ?? 2;
	return (request.serverId ? 34 : 2000) - external - saved.get(key(request)).size;
}

const imageGroups = {
	"steam-engine": 12, "burner-generator": 12, "steel-chest": 12, "copper-plate": 20, lamp: 20, "copper-cable": 22,
	wire: outage === "old-shared-artwork" ? 20 : 21,
};

// The two plates shared one emoji before their artwork changed. The third entry left the pack.
const held = {"copper-plate": "copper_plate", wire: "copper_plate", removed: "removed"};
function oldArtwork() {
	const gone = id => window.removedIcons?.some(entry => entry.oldName === held[id]);
	const rows = [["copper-plate", "Copper plate"], ["wire", "Wire"]]
		.map(row => [...row, gone(row[0]) ? "new" : "changed"]);
	return gone("removed") ? rows : [...rows, ["removed", "Removed", "unused"]];
}

// Three entries show one new image. The cable still matches the image the plate used before.
const heldShared = {
	"copper-plate": ["500000000000000000", "copper_plate"], "copper-cable": ["500000000000000000", "copper_plate"],
	wire: ["500000000000000001", "wire"],
};

function emojiFor(rows, id, state) {
	if (id === "surfexp-gateway-1") {
		return {emojiId: "500000000000000009", emojiName: "gateway_1",
			removal: {entries: 1, packs: 1, fingerprint: "d".repeat(64)}};
	}
	if (outage === "old-shared-artwork" && heldShared[id]) {
		const [emojiId, emojiName] = heldShared[id];
		return {emojiId, emojiName, removal: {entries: 2, packs: 1, fingerprint: "c".repeat(64)}};
	}
	if (outage === "old-artwork" && ["changed", "unused"].includes(state)) {
		return {emojiId: `50000000000000000${id === "removed" ? 1 : 0}`, emojiName: held[id],
			removal: {entries: id === "removed" ? 1 : 2, packs: 1, fingerprint: "b".repeat(64)}};
	}
	if (state !== "unchanged") { return {}; }
	return {
		emojiId: `40000000000000000${id === "plate-copy" ? 0 : rows.findIndex(row => row[0] === id)}`,
		removal: {entries: 3, packs: 2, fingerprint: "a".repeat(64)},
		emojiName: (id === "plate-copy" ? "iron-plate" : id).replaceAll("-", "_"),
	};
}

function aliasFixture(rows, scope) {
	if (outage === "partial-alias") {
		rows.push(["placed-pump", "Placed pump", "new", false, undefined, "entity"]);
		const pending = window.placedPlateChanged ? "changed" : "new";
		rows.push(["placed-plate", "Placed plate", synced.get(scope).has("placed-plate") ? "unchanged" : pending,
			false, undefined, "entity"]);
	}
	if (outage === "aliases" && synced.get(scope).has("iron-plate")) {
		rows.push(["plate-copy", "Plate copy", "unchanged"]);
	}
}

const numberedParameters = Array.from({length: 10}, (_, i) => `parameter-${i}`);
function parameterRows() {
	const rows = [];
	for (const [i, id] of numberedParameters.entries()) {
		for (const kind of ["item", "fluid", "entity"]) {
			rows.push([id, `Parameter ${i}`, "new", false, undefined, kind]);
		}
	}
	for (const kind of ["item", "fuel", "fluid", "signal"]) {
		rows.push([`signal-${kind}-parameter`, `Signal ${kind} parameter`, "new", false, undefined, "virtual-signal"]);
	}
	rows.push(["signal-explosion", "Explosion", "new", false, undefined, "virtual-signal"],
		["parameter-10", "Parameter 10"], ["parameter-reader", "Parameter reader", "new", false, undefined, "entity"],
		["crude-oil", "Crude oil"]);
	return rows;
}

function initialIcons(request) {
	if (outage === "empty-app" && !request.serverId) { return []; }
	if (window.gridFixture) { return ["iron-plate", "processing-unit"]; }
	if (outage === "parameters") { return numberedParameters; }
	const populated = ["synced", "aliases", "partial-alias", "no-server-remove",
		"badged", "lost-app-remove", "no-app-remove", "slow-app-remove", "remove-revoked"];
	return populated.includes(outage) ? ["iron-plate", "processing-unit"] : [];
}

/** More rows than fit on the screen. A mod pack has thousands. */
const samples = outage === "many-emojis" ? 2500 : 120 * Number(graphics || outage === "reader");

function iconReport(request) {
	if (outage === "broken-pack" && request.packId === 7) { throw new Error("Unreadable export"); }
	const destination = [server, remote].find(s => s.id === request.serverId);
	if (request.serverId && !destination) { throw new Error("Unknown server"); }
	if (destination && outage === "missing-server") { throw new Error("Unavailable"); }
	const guild = destination && {
		id: destination.id, name: serverName(destination), capacity: 50, canCreate: outage !== "cannot-create",
	};
	const rows = [
		["iron-plate", "Iron plate"], ["processing-unit", "Processing unit"],
		["nauvis", "Nauvis"],
	];
	const category = id => ({
		nauvis: "space-location", "small-biter": "entity", "signal-A": "virtual-signal", "crude-oil": "fluid",
	}[id] ?? "item");
	if (outage === "cross-category") {
		rows.push(["steel-chest", "Steel chest"],
			["steel-chest", "Steel chest (placed)", "new", false, undefined, "entity"]);
	}
	if (outage === "categories") {
		rows.push(["small-biter", "Small biter"], ["signal-A", "Signal A"], ["crude-oil", "Crude oil"]);
	}
	if (outage === "parameters") { rows.push(...parameterRows()); }
	if (outage === "mixed-icons") {
		rows.push(["copper-plate", "Copper plate", "changed"], ["wire", "Wire", "missing"],
			["belt", "Belt", "unchanged"], ["broken", "Broken", "unavailable"],
			["removed", "Removed", "unused"], ["foreign", "Foreign", "new", true]);
	}
	if (graphics) { rows[1] = ["plate-alias", "Plate alias"]; }
	const scope = key(request);
	if (!synced.has(scope)) {
		const initial = initialIcons(request);
		synced.set(scope, new Set(initial));
		saved.set(scope, new Set(initial));
	}
	for (let n = 0; n < samples; n++) { rows.push([`sample-${n}`, `Sample ${n}`]); }
	for (const row of rows) { if (synced.get(scope).has(row[0])) { row[2] = "unchanged"; } }
	aliasFixture(rows, scope);
	if (outage === "shared-art") {
		rows.push(["steam-engine", "Steam engine"], ["burner-generator", "Burner generator", "changed"]);
	}
	if (outage === "old-artwork") {
		rows.push(...oldArtwork(),
			["surfexp-gateway-1", "Surfexp gateway 1", "unused", false, undefined, "space-location"]);
	}
	if (outage === "old-shared-artwork") {
		rows.push(["copper-plate", "Copper plate", "changed"], ["copper-cable", "Copper cable", "unchanged"],
			["wire", "Wire", "changed"], ["lamp", "Lamp"]);
	}
	return {
		applicationId: inventoryBot, packName: packName(request.packId),
		layout: window.gridFixture && {packId: request.packId, revision: window.gridRevision ?? revision, groups: [
			{id: "intermediate-products", label: "Materials", png: fixture.icons[0].png,
				rows: [["item:iron-plate"], ["item:processing-unit"]]},
			{id: "space", label: "Space", png: fixture.icons[0].png, rows: [["space-location:nauvis"]]},
		]},
		packId: request.packId, revision, checkedAt: Date.UTC(2026, 11, 9, 8, 5), steps: [],
		qualities: [{id: "legendary", label: "Legendary"}],
		usable: rows.length, unique: rows.length, server: guild, remaining: freeSlots(request),
		used: (guild?.capacity ?? 2000) - freeSlots(request),
		counts: {unchanged: rows.filter(row => row[2] === "unchanged").length},
		rows: rows.map(([id, label, state = "new", conflict = false, quality, kind]) => ({
			id, label, category: kind ?? category(id), state, conflict, quality,
			imageGroup: outage === "partial-alias" && id.endsWith("-plate") ? 0 : imageGroups[id],
			...emojiFor(rows, id === "placed-plate" ? "iron-plate" : id, state),
			reusable: id === "placed-plate" || undefined,
		})),
	};
}

function iconPlan(request) {
	window.iconPack = request.packId;
	window.review = request.selection;
	window.destination = request.serverId;
	const existing = saved.get(key(request));
	const remaining = freeSlots(request);
	const action = id => (existing.has(id) ? "reuse" : "create");
	window.created = request.selection.filter(row => !existing.has(row.id)).length;
	return {
		serverId: outage === "other-server" ? remote.id : request.serverId,
		serverName: serverName([server, remote].find(s => s.id === request.serverId)),
		id: "review", applicationId: inventoryBot, packId: request.packId,
		expires: Date.now() + (outage === "expired" ? -1 : 300000),
		revision: outage === "stale" ? "replacement" : revision,
		creates: window.created, remaining: outage === "capacity" ? 1 : remaining,
		rows: (outage === "mismatch" ? [] : request.selection).map(row => ({
			...row, action: outage === "blocked" ? "conflict" : action(row.id),
		})),
	};
}

// By default two external emojis occupy slots on each destination before the first edit.
const otherEmojis = new Map();
if (outage === "empty-app") { otherEmojis.set("app", []); }
function otherResponse(request) {
	if (request instanceof ExternalEmojisRequest) {
		window.externalReads = (window.externalReads ?? 0) + 1;
		const scope = request.serverId ?? "app";
		if (!otherEmojis.has(scope)) {
			const name = ({"cross-category": "steel_chest", categories: "nauvis",
				parameters: "signal_fuel_parameter"})[outage] ?? "waving";
			otherEmojis.set(scope, [
				{id: "300000000000000001", name},
				{id: "300000000000000002", name: "wink"},
				...Array.from({length: outage === "many-emojis" ? 250 : 0}, (_, n) => (
					{id: String(310000000000000000n + BigInt(n)), name: `other_${n}`}
				)),
			]);
		}
		return {applicationId: server.id, serverId: request.serverId, canRename: outage !== "cannot-rename",
			serverName: serverName([server, remote].find(s => s.id === request.serverId)),
			emojis: otherEmojis.get(scope).map(emoji => ({
				...emoji, separateQuota: Boolean(request.serverId && emoji.name === "wink"),
			}))};
	}
	if (request instanceof RenameEmojiRequest) {
		const {serverId, id, name, oldName} = request;
		(window.renamed ??= []).push({serverId, name, oldName});
		if (outage === "rename-failure") { throw new Error("Unavailable"); }
		const found = otherEmojis.get(serverId ?? "app").find(emoji => emoji.id === id && emoji.name === oldName);
		found.name = name;
		if (outage === "delayed-rename") {
			return new Promise(resolve => { window.finishRename = () => resolve({...found}); });
		}
		return {...found};
	}
	if (request instanceof RemoveAppIconRequest || request instanceof RemoveServerIconRequest) {
		(window.removedIcons ??= []).push({...request});
		const id = request.ref.id === "plate-copy" ? "iron-plate" : request.ref.id;
		saved.get(key(request)).delete(id);
		synced.get(key(request)).delete(id);
		if (outage === "lost-app-remove") { throw new Error("Reply lost"); }
		if (outage === "slow-app-remove" || window.holdRemoval) {
			return new Promise(resolve => { window.finishAppRemove = resolve; });
		}
		return Promise.resolve();
	}
	if (request instanceof RemoveEmojiRequest) {
		(window.removed ??= []).push({...request});
		const entries = otherEmojis.get(request.serverId ?? "app");
		const index = entries.findIndex(entry => entry.id === request.id && entry.name === request.oldName);
		if (index < 0) { throw new Error("Emoji changed"); }
		entries.splice(index, 1);
		if (outage === "lost-remove-reply") { throw new Error("Connection closed after removal"); }
		if (outage === "slow-other-remove") {
			return new Promise(resolve => { window.finishOtherRemove = resolve; });
		}
		return Promise.resolve();
	}
}

function applySelection(request) {
	window.applied = request.reviewId;
	window.addAttempts = (window.addAttempts ?? 0) + 1;
	const running = outage === "progress";
	const scope = key({serverId: window.destination, packId: window.iconPack});
	if (!running && outage !== "unverified") {
		for (const row of window.review) {
			synced.get(scope).add(row.id);
			saved.get(scope).add(row.id);
		}
	}
	window.job = {
		serverId: window.destination,
		id: request.reviewId, packId: window.iconPack, total: window.review.length,
		created: running ? 1 : window.created, state: running ? "running" : "complete",
	};
	if (outage === "lost-add-reply") { throw new Error("Connection closed after applying the selection"); }
	return window.job;
}

function iconResponse(request) {
	if (request instanceof IconPacksRequest) {
		window.packReads = (window.packReads ?? 0) + 1;
		if (outage === "no-packs" && window.packReads === 1) { return []; }
		const sources = [{id: 7, name: packName(7)}];
		if (outage === "multiple-packs" || outage === "broken-pack") {
			sources.push({id: 12, name: "Pack 12"});
		}
		return sources;
	}
	if (request instanceof IconThumbnailsRequest) {
		if (window.gridFixture) {
			(window.thumbnails ??= []).push(request);
			return request.selection.map(({id}) => (
				window.missingGridThumbnails && id === "iron-plate" ? null : fixture.icons[0].png
			));
		}
		if (!graphics) { return request.selection.map(() => null); }
		(window.thumbnails ??= []).push(request);
		if (outage === "expired-graphics" && window.thumbnails.length === 1) { throw new Error("Export changed"); }
		return request.selection.map(({id, quality}) => (
			fixture.icons.find(icon => icon.name === (quality ?? id))?.png ?? null
		));
	}
	if (request instanceof PackIconDoctorRequest) {
		if (window.inventoryOffline) {
			const report = iconReport(request);
			return {...report, counts: null, used: null, remaining: null,
				rows: report.rows.map(({category, id, label, imageGroup}) => ({
					category, id, label, imageGroup, state: "unknown", conflict: false,
				}))};
		}
		if (window.holdInventory) {
			return new Promise(resolve => { window.releaseInventory = () => resolve(iconReport(request)); });
		}
		return iconReport(request);
	}
	if (request instanceof PlanIconSyncRequest) {
		const plan = iconPlan(request);
		if (outage === "delayed") { return new Promise(resolve => { window.finishPlan = () => resolve(plan); }); }
		return plan;
	}
	if (request instanceof ApplyIconSyncRequest) { return applySelection(request); }
	if (request instanceof IconJobRequest) {
		if (request.cancelId && request.cancelId === window.job?.id) { window.job.state = "cancelled"; }
		return {job: window.job};
	}
	return otherResponse(request);
}

function readStatus() {
	statusChecks += 1;
	if (outage === "missing-status" || window.statusUnavailable) { throw new Error("No status"); }
	if ((outage === "changed-bot" && statusChecks > 1) || window.replacedBot) {
		return new BotStatus("connected", "ReplacementBot", true, replacement);
	}
	if (outage === "rotation" && statusChecks === 2) {
		return new Promise(resolve => { pendingStatus = resolve; });
	}
	return bot;
}

function listedServer() {
	return outage === "changed-server" && statusChecks > 1 ? {...server, name: "Solar Two"} : server;
}

const moderators = {id: "300000000000000001", name: "Moderators"};
const commands = {kick: {
	enabled: false, allServers: false,
	description: "Remove a player", run: "/kick", servers: [1], guild: server.id,
	parameters: [{name: "player", type: "player", description: "Who to remove"}],
	roles: [moderators.id], people: [],
}, online: {
	enabled: true, allServers: false,
	description: "Show who is online", run: "/players online", servers: [1, 2], guild: server.id, parameters: [],
	roles: [moderators.id], people: [],
}, speed: {
	enabled: true, allServers: false,
	description: "Change the game speed", run: "/set-speed", servers: [1], guild: server.id,
	parameters: [{name: "speed", type: "number", description: ""}],
	// Both are gone from Discord.
	roles: ["399999999999999999"], people: ["499999999999999999"],
}};
if (outage === "commands-empty") {
	for (const name of Object.keys(commands)) { delete commands[name]; }
}
// Another admin writes to storage without updating the dashboard's last read.
window.changeCommand = (name, patch) => {
	if (patch === null) { delete commands[name]; } else { commands[name] = {...commands[name], ...patch}; }
};
if (outage === "commands-missing") { commands.speed.guild = "199999999999999999"; }
const commandCount = Number(outage?.match(/^commands-(\d+)$/)?.[1]);
for (let index = 3; index < commandCount; index++) { commands[`test${index}`] = commands.online; }
const commandAccess = permission => (
	(outage?.startsWith("commands") || permission !== "chat_relay.commands.manage")
		&& !(outage === "commands-reader" && permission === "core.instance.send_rcon")
);
function commandResponse(request) {
	if (request instanceof ListServersRequest && outage === "commands-one") {
		return {listed: true, servers: [remote]};
	}
	if (request instanceof DiscordCommandsRequest) { return {...commands}; }
	if (request instanceof FindPeopleRequest) {
		window.peopleAsked = [...window.peopleAsked ?? [], request.text];
		if (outage === "commands-offline" || outage === "commands-missing") {
			return {listed: false, people: []};
		}
		const all = [
			{id: "400000000000000001", username: "ada_l", avatar: "a1b2"},
			{id: "400000000000000002", username: "adam", avatar: null},
		];
		return {listed: true, people: all.filter(({id, username}) => (
			id === request.text || username.startsWith(request.text.toLowerCase())
		))};
	}
	if (request instanceof ListRolesRequest) {
		if (outage === "commands-offline" || outage === "commands-missing") {
			return {listed: false, roles: []};
		}
		return {listed: true, roles: [moderators, {id: "300000000000000002", name: "Helpers"}]};
	}
	if (request instanceof SaveDiscordCommandRequest) {
		window.commandSave = request;
		if (outage === "commands-refused" && commands.online.description === "Show who is online") {
			commands.online = {...commands.online, description: "Changed by Bo"};
		}
		if (window.failCommand) {
			window.failCommand = false;
			throw new Error("Discord did not answer in time");
		}
		const stored = Object.hasOwn(commands, request.name) ? commands[request.name] : null;
		const conflict = commandConflict(request, stored);
		if (conflict) { return conflict; }
		if (request.command) { commands[request.name] = request.command; } else { delete commands[request.name]; }
		// The Discord server that no longer has the command was not told.
		const offline = outage === "commands-offline" && request.command?.guild !== stored?.guild;
		return {saved: true, note: offline ? "Saved. Discord could not be told." : null};
	}
	return undefined;
}

function commandConflict(request, stored) {
	const failed = outage === "commands-restore-failed";
	if (JSON.stringify(stored) !== JSON.stringify(request.expected)) {
		const note = "Discord may still show your unsaved edit to /online.";
		return {saved: false, stored, ...failed && {note}};
	}
	if ((outage === "commands-taken" || failed) && !request.replace) {
		return {
			saved: false, taken: failed ? "My description" : "Status of the shop",
			session: "bot", identity: "registration",
		};
	}
	return undefined;
}

// Clusterio stores a switch as a boolean and patches the plugin events.
function store(written) {
	for (const [field, value] of Object.entries(written)) {
		config[field] = typeof value === "object" ? {...config[field], ...value}
			: {true: true, false: false}[value] ?? (value || null);
	}
}

function instanceConfig(id) {
	if (outage === "move" && id === 1) { return {[fields.INSTANCE_MAINTENANCE]: maintenance.id}; }
	return instanceOverrides.get(id) ?? {};
}

function saveModeratorRoute() {
	config["chat_relay.plugin_notifications"] = {"guard.griefing": {enabled: true, maintenance: true}};
}

function saveController(request) {
	window.saveAttempts = (window.saveAttempts ?? 0) + 1;
	if (window.failWrite) {
		window.failWrite = false;
		window.failRead = outage === "save-and-refresh-error";
		throw new Error("Internal write failure");
	}
	if (outage === "provider-defaults-late") { saveModeratorRoute(); }
	if (outage === "late-autosave-enabled") { config[NOTICES.AUTOSAVE.field] = true; }
	if (outage === "late-prefix-conflict") { config[fields.GAME_PREFIX] = "[Theirs]"; }
	for (const route of request.routes ?? []) {
		verifyRoute(route, instances.get(route.instanceId).name, instanceConfig(route.instanceId));
	}
	verifyExpected(request, new Map(fields.valuesOf(null, config)));
	window.controllerWrites = request.fields;
	store(request.fields);
	const pluginField = "chat_relay.plugin_templates";
	if (outage === "provider-delayed-merge" && !window.finishTemplateSave) {
		const merged = JSON.stringify({
			...JSON.parse(request.fields[pluginField]),
			"another_plugin.ready": {schema: "", override: "Another admin's wording"},
		});
		return new Promise(resolve => {
			window.finishTemplateSave = () => {
				config[pluginField] = merged;
				resolve(storedSettings(null, request.fields, config));
			};
		});
	}
	return storedSettings(null, request.fields, config);
}

function saveInstance(request) {
	const id = request.instanceId;
	if (outage === "late-route-conflict" || (outage === "late-both-conflict" && id === 1)) {
		instanceOverrides.set(2, {[fields.INSTANCE_CHANNEL]: maintenance.id});
	}
	if (outage === "late-maintenance-conflict" || (outage === "late-both-conflict" && id === 1)) {
		instanceOverrides.set(1, {[fields.INSTANCE_MAINTENANCE]: second.id});
	}
	if (outage === "late-same-conflict") { instanceOverrides.delete(2); }
	verifyRoute(request, instances.get(id).name, instanceConfig(id), request.fields);
	instanceOverrides.set(id, {...instanceOverrides.get(id), ...request.fields});
	(window.savedInstances ??= []).push(id);
	window.instanceWrites = request.fields;
	return storedSettings(id, request.fields, instanceOverrides.get(id));
}

export const ControlContext = createContext({
	pluginInfos: new Map(window.pluginInfos ?? [["asset_library", {enabled: true}]]),
	connector: {on: window.addEventListener.bind(window), off: window.removeEventListener.bind(window)},
	async sendTo(address, request) {
		window.sentToGame = {...address, command: request.command};
		if (outage === "commands-refused") { throw new Error("Session closed"); }
		if (outage === "commands-late") {
			return new Promise(resolve => { window.gameReply = resolve; });
		}
		return "Online players (1):\n  Ada (online)\n";
	},
	async send(request) {
		checkLookupAccess(request);
		const response = previewResponse(request);
		if (response !== undefined) { return response; }
		if (request instanceof ControllerConfigGetRequest) {
			if (window.failRead) {
				window.failRead = false;
				throw new Error("Internal read failure");
			}
			return config;
		}
		if (request instanceof InstanceConfigGetRequest) { return instanceConfig(request.id); }
		if (request instanceof BotStatusRequest) { return readStatus(); }
		if (request instanceof ControllerConfigSetRequest && outage === "rotation" && pendingStatus) {
			// Deliver the obsolete health check after saving, before the next connecting poll.
			window.setTimeout(pendingStatus, 100, bot);
			bot = new BotStatus("connected", "ReplacementBot", true, "100000000000000005");
			return undefined;
		}
		if (request instanceof ControllerSettingsSaveRequest) { return saveController(request); }
		if (request instanceof ControllerConfigSetRequest) {
			window.controllerWrites = request.fields;
			return undefined;
		}
		if (request instanceof InstanceSettingsSaveRequest) { return saveInstance(request); }
		if (request instanceof TestNotificationRequest) {
			window.testNotice = request;
			if (window.holdTest) {
				return new Promise((resolve, reject) => {
					window.finishTest = ok => {
						if (ok) { resolve(); } else { reject(new Error("Test failed in #chat")); }
					};
				});
			}
			return undefined;
		}
		if (request instanceof CheckInviteRequest) { return inviteCheck(request.invite); }
		if (request instanceof ListServersRequest) {
			if (outage === "new-bot" && !window.joinedServer) {
				return new Promise(resolve => { window.replyServers = resolve; });
			}
			if (failServers) {
				failServers = false;
				throw new Error("Server lookup interrupted");
			}
			return {listed: true, servers: [listedServer(), remote]};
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
const settingsAccess = permission => (
	!(outage === "controller-reader" && permission === "core.controller.update_config")
		&& !(outage === "no-controller" && permission === "core.controller.get_config")
		&& !(outage === "hidden-instances" && permission === "core.instance.get_config")
);
export function useAccount() {
	const [canRemove, setCanRemove] = useState(outage !== "no-remove");
	const [channelAccess, setChannelAccess] = useState(canCheck);
	useEffect(() => {
		const change = () => setChannelAccess(canCheck);
		window.addEventListener("channel-access", change);
		return () => window.removeEventListener("channel-access", change);
	}, []);
	useEffect(() => {
		if (outage !== "remove-revoked") { return; }
		const change = event => setCanRemove(event.detail);
		window.addEventListener("remove-access", change);
		return () => window.removeEventListener("remove-access", change);
	}, []);
	return {
		hasPermission: permission => commandAccess(permission)
			&& (channelAccess || permission !== CHECK_CHANNEL_PERMISSION)
			&& !(outage === "reader" && permission === "chat_relay.icons.manage")
			&& !(outage === "no-rename" && permission === "chat_relay.emojis.rename")
			&& (canRemove || permission !== "chat_relay.emojis.remove")
			&& ((canRemove && outage !== "no-app-remove") || permission !== "chat_relay.icons.remove")
			&& ((canRemove && outage !== "no-server-remove") || permission !== "chat_relay.server_emojis.remove")
			&& !(outage === "app-only" && permission === "chat_relay.server_emojis.manage")
			&& settingsAccess(permission)
			&& !(outage === "no-subscribe" && permission === "core.mod_pack.subscribe")
			&& !(outage === "no-access" && permission === "core.mod_pack.list"),
	};
}
export function useInstances() {
	const [current, setCurrent] = useState(instances);
	useEffect(() => {
		if (outage === "commands-late") {
			window.moveGame = () => setCurrent(new Map(instances)
				.set(1, {...instances.get(1), status: "stopped"})
				.set(2, {...instances.get(2), status: "running"}));
		}
	}, []);
	useEffect(() => {
		if (outage?.startsWith("provider-route-")) {
			const reroute = () => {
				if (outage.endsWith("-default")) { config[fields.DEFAULT_MAINTENANCE] = second.id; }
				if (outage.endsWith("-instance")) { instanceOverrides.set(1, {[fields.INSTANCE_CHANNEL]: second.id}); }
				if (outage.endsWith("-aux")) { instanceOverrides.set(1, {[fields.INSTANCE_MAINTENANCE]: second.id}); }
			};
			window.addEventListener("other-admin", reroute);
			return () => window.removeEventListener("other-admin", reroute);
		}
		if (outage === "provider-defaults-conflict") {
			window.addEventListener("other-admin", saveModeratorRoute);
			return () => window.removeEventListener("other-admin", saveModeratorRoute);
		}
		if (outage === "settings-conflict") {
			const edit = () => {
				config[fields.GAME_PREFIX] = "[Theirs]";
				instanceOverrides.set(2, {[fields.INSTANCE_CHANNEL]: maintenance.id});
			};
			window.addEventListener("other-admin", edit);
			return () => window.removeEventListener("other-admin", edit);
		}
		const conflict = {
			"provider-mode-conflict": fields.SEPARATE_MAINTENANCE,
			"chat-conflict": fields.TO_DISCORD,
			"autosave-conflict": NOTICES.AUTOSAVE.maintenanceField,
			"join-conflict": NOTICES.LEAVE.field,
		}[outage];
		if (conflict) {
			const changeMode = () => { config[conflict] = false; };
			window.addEventListener("other-admin", changeMode);
			return () => window.removeEventListener("other-admin", changeMode);
		}
		if (["provider-stale", "provider-conflict", "destination-conflict"].includes(outage)) {
			const optOut = () => {
				if (outage === "destination-conflict") {
					config[NOTICES.RESEARCH.maintenanceField] = true;
					config[NOTICES.RESEARCH.bothField] = true;
				}
				config["chat_relay.plugin_notifications"] = {};
				instances.set(3, {id: 3, name: "Dev Three"});
				setCurrent(new Map(instances));
			};
			window.addEventListener("other-admin", optOut);
			return () => window.removeEventListener("other-admin", optOut);
		}
	}, []);
	return [current];
}
export const notifyErrorHandler = () => error => {
	throw error;
};
export const PageLayout = ({children, nav}) => <main>
	{nav.length > 1 && <nav style={{marginBottom: 12}}>{nav.map(({path, name}, i) => <span key={i}>
		{i > 0 && " / "}{path ? <Link to={path}>{name}</Link> : name}
	</span>)}</nav>}
	{children}
</main>;
export const PageHeader = ({title, extra}) => (
	<header style={{display: "flex", flexWrap: "wrap", alignItems: "center", marginBottom: 16}}>
		<h2 style={{margin: 0}}>{title}</h2>
		<div style={{marginLeft: "auto"}}>{extra}</div>
	</header>
);
export const Link = props => <RouterLink style={{color: "#79b7ff"}} {...props} />;
