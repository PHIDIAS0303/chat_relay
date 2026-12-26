import {useContext, useEffect, useLayoutEffect, useRef, useState} from "react";
import {ControlContext, useAccount} from "@clusterio/web_ui";
import {RobotOutlined, ReloadOutlined} from "@ant-design/icons";
import {Avatar, Button, Select, Spin} from "antd";
import {
	ApplyIconSyncRequest, botAvatarUrl, IconJobRequest, IconPacksRequest, MANAGE_ICONS_PERMISSION,
	PackIconDoctorRequest, PlanIconSyncRequest, REMOVE_APP_ICON_PERMISSION, RemoveAppIconRequest,
	RENAME_EMOJI_PERMISSION, REMOVE_SERVER_ICON_PERMISSION, RemoveServerIconRequest,
	type BotStatus, type IconJob, type ServerEntry,
} from "../index.js";
import {layoutFor} from "./emojiLayout.js";
import type {View} from "./emojiCatalog.js";
import {ICON_CAPACITY, type IconReport, type ReportRow} from "../lib/iconReport.js";
import {planProblem, removalTarget, UNVERIFIED_SELECTION} from "../lib/iconReview.js";
import {ServerLabel} from "./ServerSelect.js";
import {useRemovalQueue} from "./EmojiRemoval.js";
import type {OtherEmojiProps} from "./OtherEmojis.js";
import {IconRegistry, PackLink, SwitchingInventory} from "./IconRegistry.js";
import {imageGuide} from "./ImageExport.js";
import type {BotRowProps} from "./Bot.js";

function jobName(job: IconJob, destination: Destination) {
	if (!job.serverId) { return destination.serverId ? "Discord app" : destination.name; }
	return destination.guilds.find(server => server.id === job.serverId)?.name ?? job.serverName ?? "Discord server";
}

function summary(job: IconJob, destination: Destination) {
	const name = jobName(job, destination);
	const suffix = job.created === 1 ? "" : "s";
	if (job.state === "complete") { return `${name} · Created ${job.created} emoji${suffix}.`; }
	const reason = job.state === "cancelled" ? "Stopped" : "Upload failed";
	return `${name} · ${reason} after ${job.created} upload${suffix}. Try again to reuse completed uploads.`;
}

interface Destination {
	servers: boolean;
	guilds: ServerEntry[];
	serverId?: string;
	name: string;
	active: boolean;
	choose(id?: string, replace?: boolean): void;
}

interface ArtworkSource {
	id?: number;
	serverId?: string;
	switching?: IconReport;
	keep?: {revision: string | null; keys: Set<string>};
}

function retainedSelection(source: ArtworkSource, report: IconReport | null) {
	if (!report || !source.keep || source.id !== report.packId || source.keep.revision !== report.revision) {
		return undefined;
	}
	return source.keep.keys;
}

function matchesDestination(bot: BotStatus | null, destination: Destination, report?: IconReport | null) {
	if (bot?.state !== "connected" || !bot.userId || !bot.name) { return false; }
	if (report && report.applicationId !== bot.userId) { return false; }
	if (!destination.serverId) { return !report?.server && bot.name === destination.name; }
	const guild = destination.guilds.find(entry => entry.id === destination.serverId);
	return Boolean(guild && (!report || (report.server?.id === guild.id && report.server.name === guild.name)));
}

/** The report of the selected artwork source and destination, and the upload that is running. */
function useIconReport(mayManage: boolean, destination: Destination) {
	const {serverId, servers: mayUseServers, active: visible, choose} = destination;
	const control = useContext(ControlContext);
	const [packs, setPacks] = useState<{id: number; name: string}[]>();
	const [source, refresh] = useState<ArtworkSource>({serverId});
	const [report, setReport] = useState<IconReport | null>();
	const [job, setJob] = useState<IconJob>();
	const [result, setResult] = useState<string | IconJob>("");
	const tracking = useRef<string | undefined>(undefined);

	// Discard a stale selection before the next destination can receive an action.
	if (source.serverId !== serverId) {
		const previous = report ?? source.switching;
		setReport(undefined);
		setResult("");
		refresh({id: previous?.packId ?? source.id, serverId, switching: previous});
	}

	function reload(id = report?.packId ?? source.id, keep?: ArtworkSource["keep"]) {
		setReport(undefined);
		setResult("");
		const switching = report && report.packId === id && layoutFor(report) ? report : undefined;
		refresh({id, serverId, keep, switching});
	}

	useEffect(() => {
		let active = true;
		let timer: number;
		async function check() {
			try {
				const latest = mayManage && (await control.send(new IconJobRequest())).job;
				if (!active) { return; }
				if (latest && (latest.state === "running" || latest.state === "stopping")) {
					tracking.current = latest.id;
					setJob(latest);
					if (source.id !== latest.packId) {
						refresh({serverId: source.serverId, id: latest.packId});
						return;
					}
					timer = window.setTimeout(check, 800);
					return;
				}
				setJob(undefined);
				if (latest && latest.id === tracking.current) { setResult(latest); }
				tracking.current = undefined;
				const available = await control.send(new IconPacksRequest());
				if (!active) { return; }
				setPacks(available);
				const pack = available.find(item => item.id === source.id) ?? available[0];
				if (!pack) { setReport(null); return; }
				const data = await control.send(new PackIconDoctorRequest(pack.id, source.serverId));
				if (data.packId !== pack.id || data.server?.id !== source.serverId) {
					throw new Error("Artwork source or emoji destination changed");
				}
				if (active) { setReport(data); }
			} catch {
				if (active) { setJob(undefined); setReport(null); }
			}
		}
		void check();
		return () => { active = false; window.clearTimeout(timer); };
	}, [control, source, mayManage]);

	useEffect(() => {
		if (visible && job && job.serverId !== serverId && (!job.serverId || mayUseServers)) {
			choose(job.serverId, true);
		}
	}, [visible, job, serverId, mayUseServers, choose]);

	return {packs, source, report, job, result, setResult, reload, tracking};
}

function useInventory(mayManage: boolean, destination: Destination, botProps: BotRowProps) {
	const tokenDraft = botProps.token !== null;
	const {serverId, active: visible} = destination;
	const control = useContext(ControlContext);
	const {packs, source, report, job, result, setResult, reload, tracking} = useIconReport(mayManage, destination);
	const [starting, setStarting] = useState(false);
	const [upload, setUpload] = useState<IconJob>();

	async function cancel() {
		const current = upload ?? job;
		if (!current) { return; }
		mixed.current = false;
		try { await control.send(new IconJobRequest(current.id)); } catch {
			setResult("Couldn’t confirm cancellation. Check progress before trying again.");
		}
	}

	// A short-lived plan only authorizes this view. Abandon it on navigation or a token edit.
	const pending = useRef(false);
	const verified = botProps.answered && matchesDestination(botProps.bot, destination, report);
	useLayoutEffect(() => () => { pending.current = false; }, [
		report, tokenDraft, visible, mayManage, verified, destination.name,
	]);
	const packId = report?.packId;
	const canUpload = verified && mayManage && report?.counts && (!report.server || report.server.canCreate);
	const permission = serverId ? REMOVE_SERVER_ICON_PERMISSION : REMOVE_APP_ICON_PERMISSION;
	const removeAccess = useAccount().hasPermission(permission);
	const canRemove = Boolean(verified && mayManage && report?.counts && removeAccess && visible && !tokenDraft);
	const mixed = useRef(false);
	useLayoutEffect(() => () => { mixed.current = false; }, [canRemove, canUpload, report, destination.name]);
	const {run, progress} = useRemovalQueue(canRemove, report);
	// Once confirmed, a removal still needs to refresh its own report while the tab is hidden.
	const deleting = useRef<IconReport | null>(null);
	useLayoutEffect(() => () => { deleting.current = null; }, [report]);
	async function remove(rows: ReportRow[], keep: Set<string>, added?: number) {
		const app = report?.applicationId;
		if (!canRemove || !report || !app || typeof packId !== "number" || starting || deleting.current
			|| !rows.length || rows.some(row => !report.rows.includes(row))) { return; }
		deleting.current = report;
		setStarting(true);
		setResult("");
		const outcome = await run(rows, async row => {
			const args = removalTarget(app, packId, row);
			if (report.server) {
				await control.send(new RemoveServerIconRequest(...args, report.server.id, report.server.name));
			} else {
				await control.send(new RemoveAppIconRequest(...args));
			}
		});
		setStarting(false);
		if (deleting.current === report && outcome) {
			deleting.current = null;
			reload(packId, {revision: report.revision, keys: keep});
			const {count, failed} = outcome;
			const status = rows.length === 1 ? `Removed :${rows[0].emojiName}: from ${destination.name}.`
				: `Removed ${count} of ${rows.length} emojis from ${destination.name}.`;
			if (added !== undefined && !failed && count === rows.length) {
				setResult(`${destination.name} · Added ${added} · Removed ${count}`);
			} else if (failed) {
				setResult(`Couldn’t confirm removal. ${count} confirmed. Check the refreshed list.`);
			} else {
				setResult(count === rows.length ? status : `Stopped. ${status}`);
			}
		}
	}

	// Only a positively completed upload for this exact plan may start the destructive part.
	async function finishUpload(initial: IconJob, planId: string) {
		let current: IconJob | undefined = initial;
		while (mixed.current && current?.id === planId && current.serverId === serverId && current.packId === packId) {
			if (current.state === "complete") { return current; }
			if (current.state !== "running") { break; }
			setUpload(current);
			await new Promise(resolve => window.setTimeout(resolve, 800));
			if (!mixed.current) { break; }
			current = (await control.send(new IconJobRequest())).job;
		}
		return false;
	}

	async function sync(rows: ReportRow[], keep?: Set<string>, after?: ReportRow[]) {
		if (!canUpload || !report || typeof packId !== "number" || starting || tokenDraft || !visible) { return; }
		setStarting(true);
		setResult("");
		pending.current = true;
		mixed.current = Boolean(after?.length && canRemove);
		try {
			const plan = await control.send(new PlanIconSyncRequest({packId},
				rows.map(({category, id}) => ({category, id})), serverId));
			if (!pending.current || (after?.length && !mixed.current)) { return; }
			const problem = planProblem(plan, report, rows, serverId, Date.now());
			if (problem) { return problem; }
			tracking.current = plan.id;
			const retained = keep && {revision: report.revision, keys: keep};
			try {
				const initial = await control.send(new ApplyIconSyncRequest(plan.id));
				if (after?.length) {
					const complete = await finishUpload(initial, plan.id);
					setUpload(undefined);
					if (complete && mixed.current && pending.current) {
						tracking.current = undefined;
						await remove(after, new Set(), complete.created);
						return;
					}
					reload(packId, retained);
					setResult("Upload stopped or changed. No removals were started.");
					return;
				}
				reload(packId, retained);
			} catch {
				// Read the job and inventory again. A lost reply may still mean the add succeeded.
				reload(packId, retained);
				setResult("Couldn’t confirm the upload. Check progress before trying again.");
			}
		} catch {
			return UNVERIFIED_SELECTION;
		} finally {
			setUpload(undefined);
			mixed.current = false;
			setStarting(false);
			pending.current = false;
		}
	}

	async function applyGrid(add: ReportRow[], removing: ReportRow[]) {
		if (removing.length && !canRemove) { return UNVERIFIED_SELECTION; }
		if (add.length) { return sync(add, undefined, removing); }
		await remove(removing, new Set(), 0);
		return undefined;
	}

	return {
		packs, source, report, job: upload ?? job, mixing: Boolean(upload), result, verified,
		sync: canUpload ? sync : undefined, applyGrid,
		remove: canRemove ? remove : undefined, progress, cancel, reload, starting, setResult,
	};
}

export function EmojiTab({botProps, canAskBot, destination}: {
	botProps: BotRowProps; canAskBot: boolean; destination: Destination;
}) {
	const account = useAccount();
	const read = canAskBot && account.hasPermission("core.mod_pack.list");
	const mayManage = botProps.mayWrite && Boolean(account.hasPermission(MANAGE_ICONS_PERMISSION));
	return <div className="cr-dashboard">
		{read ? <Inventory key={`${botProps.bot?.userId}/${destination.servers}`} botProps={botProps}
			mayManage={mayManage} destination={destination} />
			: <p className="cr-muted">Viewing emojis requires access to mod packs and Discord channel checks.</p>}
	</div>;
}

function DestinationHeading({bot, destination, applying}: {
	bot: BotStatus | null; destination: Destination; applying: boolean;
}) {
	const {guilds, serverId, servers, choose} = destination;
	const app = <span className="ir-destination">
		<Avatar size={34} src={botAvatarUrl(bot)} icon={<RobotOutlined />} alt="" />
		<span>{bot?.name || "Discord app"}</span><small>App</small>
	</span>;
	const names = new Map<string, number>();
	for (const server of guilds) { names.set(server.name, (names.get(server.name) ?? 0) + 1); }
	const options = [{value: "", label: app}, ...guilds.map(server => {
		const duplicate = names.get(server.name) !== 1;
		const label = <span className="ir-destination">
			<ServerLabel server={server} showId={duplicate} />{!duplicate && <small>Server</small>}
		</span>;
		return {value: server.id, label};
	})];
	if (serverId && !guilds.some(server => server.id === serverId)) {
		options.push({value: serverId, label: <span>{destination.name}</span>});
	}
	return <h3 className="ir-title">
		{servers ? <Select aria-label="Destination" disabled={applying} value={serverId ?? ""}
			onChange={value => choose(value || undefined)} popupMatchSelectWidth={320} options={options}
			size="large" virtual={false} /> : app}
	</h3>;
}

function jobResult(result: string | IconJob, destination: Destination) {
	if (!result) { return null; }
	return <p role="status">{typeof result === "string" ? result : summary(result, destination)}</p>;
}

function Capacity({report, delta}: {report?: IconReport | null; delta: number}) {
	if (!report) { return <div className="ir-stats" role="status">Checking slots…</div>; }
	const limit = report.server?.capacity ?? ICON_CAPACITY;
	const free = report.remaining;
	const used = report.used ?? (free === null ? null : limit - free);
	const projected = used === null ? undefined : Math.max(0, used + delta);
	const over = projected !== undefined && projected > limit;
	return <div className="ir-stats" data-over={over} aria-live="polite">
		<div><strong>{projected?.toLocaleString() ?? "Unknown"}</strong> of {limit.toLocaleString()} slots used</div>
		{over ? <small>{(projected - limit).toLocaleString()} over</small> : delta !== 0 && <small>Preview</small>}
		<progress max={Math.max(1, limit)} value={projected}
			aria-label={report.server ? "Server emoji slots in use" : "App emoji slots in use"} />
	</div>;
}

function pendingGrid({report, source, job, mixing}: ReturnType<typeof useInventory>) {
	const previous = report === undefined ? source.switching : job && !mixing && report;
	return previous && layoutFor(previous) ? previous : undefined;
}

function Inventory({mayManage, destination, botProps}: {
	mayManage: boolean; destination: Destination; botProps: BotRowProps;
}) {
	const {bot, answered, onRecheck} = botProps;
	const tokenDraft = botProps.token !== null;
	const inventory = useInventory(mayManage, destination, botProps);
	const {packs, source, report, job, result, reload, starting, verified} = inventory;
	const [renaming, setRenaming] = useState(false);
	const [delta, setDelta] = useState(0);
	// Only reuse the artwork during a refresh. Permissions and capacity require the new report.
	const pending = pendingGrid(inventory);
	const artwork = report ?? pending;
	// A tab change can unmount the external list before Discord replies. Only refresh its original inventory.
	const activeSource = useRef(source);
	useLayoutEffect(() => { activeSource.current = source; }, [source]);
	const applying = starting || Boolean(job) || renaming;
	const account = useAccount();
	const rename = mayManage && account.hasPermission(RENAME_EMOJI_PERMISSION);
	const other = rename && bot?.userId ? {
		applicationId: bot.userId, serverId: destination.serverId, destination: destination.name,
		disabled: starting || tokenDraft || !verified || !destination.active, onBusy: setRenaming,
		onRemoved: (notice: string) => {
			if (activeSource.current !== source) { return; }
			reload();
			inventory.setResult(notice);
		},
	} : undefined;
	return <section className="cr-panel ir-panel">
		<div className="cr-between ir-header">
			<div className="ir-heading" title={destination.serverId ? "Shared with everyone in this Discord server."
				: "Available to this bot across Discord servers."}>
				<DestinationHeading bot={bot} destination={destination} applying={applying} />
			</div>
			{artwork && <PackLink report={artwork} />}
			{artwork && <Capacity report={report} delta={delta} />}
			<div className="ir-line ir-controls">
				<Button title="Refresh" aria-label="Refresh" disabled={applying || report === undefined}
					icon={<ReloadOutlined />} onClick={() => {
						onRecheck();
						reload();
					}} />
			</div>
		</div>
		<div className="ir-bar ir-source">
			{packs && packs.length > 1 && <label>Artwork source
				<select disabled={applying} value={report?.packId ?? source.id ?? packs[0].id}
					onChange={e => reload(Number(e.target.value))}>
					{packs.map(pack => <option key={pack.id} value={pack.id}>{pack.name} (#{pack.id})</option>)}
				</select>
			</label>}
		</div>
		{mayManage && answered && !verified && report && <p role="alert">
			Couldn’t verify the destination. Refresh to check the connected bot and server.
		</p>}
		{jobResult(result, destination)}
		<InventoryContent pending={pending} onSlotChange={setDelta}
			inventory={inventory} tokenDraft={tokenDraft} destination={destination} other={other} renaming={renaming} />
	</section>;
}

function useEmojiView(report: IconReport | null | undefined, other?: OtherEmojiProps) {
	const [view, setView] = useState<View>();
	if (report && !view) {
		const installed = report.counts?.unchanged || (other && report.used);
		const initial = report.counts ? "available" : "all";
		setView(installed ? "installed" : initial);
	}
	return [view ?? "all", setView] as const;
}

function InventoryError({packs, source}: ReturnType<typeof useInventory>) {
	if (packs?.length === 0) {
		return <p role="status">
			No artwork available. Chat, notifications and emojis already added keep working.
			To add icons, <a target="_blank" rel="noopener noreferrer" href={imageGuide}>set up a catalog</a>.
		</p>;
	}
	return <p role="alert">{source.serverId ? "Couldn’t read server emojis. Check access and refresh."
		: "Couldn’t read the registry. Check permissions and refresh."}</p>;
}

function InventoryContent({inventory, tokenDraft, destination, other, renaming, pending, onSlotChange}: {
	pending?: IconReport; onSlotChange(delta: number): void;
	destination: Destination; other?: OtherEmojiProps; renaming: boolean;
	inventory: ReturnType<typeof useInventory>; tokenDraft: boolean;
}) {
	const {source, report, job, sync, starting, cancel} = inventory;
	// Keep the confirmed selection visible and locked while its upload is running.
	const externalJob = job && !inventory.mixing;
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState("all");
	const [view, setView] = useEmojiView(report, other);
	const progress = useRef<HTMLSpanElement>(null);
	useEffect(() => { progress.current?.focus(); }, [job?.id]);
	return <>
		{job && <div className="ir-bar">
			<span role="status" ref={progress} tabIndex={-1}>
				{jobName(job, destination)} · Adding emojis
				{" · "}{job.created} of {job.total} uploaded</span>
			<progress value={job.created} max={Math.max(1, job.total)} aria-label="Upload progress" />
			<button disabled={job.state === "stopping"} onClick={cancel}>
				{job.state === "stopping" ? "Stopping…" : "Stop after current icon"}
			</button>
		</div>}
		{!job && report === undefined && !pending && (source.switching
			? <SwitchingInventory pack={source.switching} name={destination.name}
				filter={filter} query={query} other={other} />
			: <Spin />)}
		{report === null && <InventoryError {...inventory} />}
		{report?.server && !report.server.canCreate
			&& <p role="alert">The bot needs Create Expressions on {report.server.name} to add emojis.</p>}
		{sync && tokenDraft && <p role="status">
			Save or discard the bot token change in Settings before editing emojis.
		</p>}
		{(pending || (report !== undefined && !externalJob)) && <IconRegistry report={pending ?? report ?? null}
			active={destination.active} loading={Boolean(pending)} onSlotChange={onSlotChange}
			applyGrid={inventory.applyGrid}
			sync={externalJob ? undefined : sync} remove={externalJob ? undefined : inventory.remove}
			progress={inventory.progress}
			name={destination.name} other={other} busy={starting || renaming || Boolean(pending)}
			tokenDraft={tokenDraft}
			keep={retainedSelection(source, report ?? null)}
			view={view} setView={setView}
			query={query} setQuery={setQuery} filter={filter} setFilter={setFilter} />}
	</>;
}
