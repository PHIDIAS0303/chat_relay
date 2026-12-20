import {useContext, useEffect, useLayoutEffect, useRef, useState} from "react";
import {ControlContext, useAccount} from "@clusterio/web_ui";
import {RobotOutlined, ReloadOutlined} from "@ant-design/icons";
import {Avatar, Button, Select, Spin} from "antd";
import {
	ApplyIconSyncRequest, botAvatarUrl, IconJobRequest, IconPacksRequest, MANAGE_ICONS_PERMISSION,
	PackIconDoctorRequest, PlanIconSyncRequest, RENAME_EMOJI_PERMISSION,
	type BotStatus, type IconJob, type ServerEntry,
} from "../index.js";
import type {IconReport, ReportRow} from "../lib/iconReport.js";
import {ServerLabel} from "./ServerSelect.js";
import {OtherEmojis} from "./OtherEmojis.js";
import {IconRegistry} from "./IconRegistry.js";
import {GraphicsThumbnails} from "./GraphicsThumbnails.js";
import type {BotRowProps} from "./Bot.js";

declare const staticRoot: string;

function summary(job: IconJob) {
	const destination = job.serverId ? `Server ${job.serverName ?? job.serverId}` : "Discord app";
	const suffix = job.created === 1 ? "" : "s";
	if (job.state === "complete") { return `${destination} · Sync complete. Created ${job.created} icon${suffix}.`; }
	const reason = job.state === "cancelled" ? "Sync stopped" : "Sync failed";
	return `${destination} · ${reason} after ${job.created} upload${suffix}. Sync again to reuse completed uploads.`;
}

interface Destination {
	servers: boolean;
	guilds: ServerEntry[];
	serverId?: string;
	name: string;
	active: boolean;
	choose(id?: string, replace?: boolean): void;
}

function matchesDestination(bot: BotStatus | null, destination: Destination, report?: IconReport | null) {
	if (bot?.state !== "connected" || !bot.userId || !bot.name) { return false; }
	if (report && report.applicationId !== bot.userId) { return false; }
	if (!destination.serverId) { return !report?.server && bot.name === destination.name; }
	const guild = destination.guilds.find(entry => entry.id === destination.serverId);
	return Boolean(guild && (!report || (report.server?.id === guild.id && report.server.name === guild.name)));
}

function useInventory(mayManage: boolean, destination: Destination, botProps: BotRowProps) {
	const tokenDraft = botProps.token !== null;
	const {serverId, servers: mayUseServers, active: visible, choose} = destination;
	const control = useContext(ControlContext);
	const [packs, setPacks] = useState<{id: number; name: string}[]>();
	const [source, refresh] = useState<{id?: number; serverId?: string}>({serverId});
	const [report, setReport] = useState<IconReport | null>();
	const [job, setJob] = useState<IconJob>();
	const [result, setResult] = useState("");
	const [starting, setStarting] = useState(false);
	const tracking = useRef<string | undefined>(undefined);

	// Discard a stale selection before the next destination can receive an action.
	if (source.serverId !== serverId) { reload(); }

	function reload(id = report?.packId ?? source.id) {
		setReport(undefined);
		setResult("");
		refresh({id, serverId});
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
						refresh({...source, id: latest.packId});
						return;
					}
					timer = window.setTimeout(check, 800);
					return;
				}
				setJob(undefined);
				if (latest && latest.id === tracking.current) { setResult(summary(latest)); }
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

	async function cancel() {
		if (!job) { return; }
		try { await control.send(new IconJobRequest(job.id)); } catch {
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
	async function sync(rows: ReportRow[]) {
		if (!canUpload || !report || typeof packId !== "number" || starting || tokenDraft || !visible) { return; }
		setStarting(true);
		setResult("");
		pending.current = true;
		try {
			const plan = await control.send(new PlanIconSyncRequest({packId},
				rows.map(({category, id}) => ({category, id})), serverId));
			if (!pending.current) { return; }
			if (serverId !== plan.serverId || report.server?.name !== plan.serverName
				|| report.revision !== plan.revision || report.applicationId !== plan.applicationId
				|| packId !== plan.packId || plan.rows.length !== rows.length || plan.expires <= Date.now()
				|| plan.rows.some((row, i) => row.category !== rows[i].category || row.id !== rows[i].id
					|| row.quality || row.action === "conflict" || row.action === "unavailable")) {
				throw new Error("Inventory or selection changed");
			}
			if (plan.creates > plan.remaining) {
				return `Sync needs ${plan.creates} slots. ${plan.remaining} available. Select fewer icons.`;
			}
			tracking.current = plan.id;
			try {
				await control.send(new ApplyIconSyncRequest(plan.id));
				reload();
			} catch {
				reload();
				setResult("Couldn’t confirm the sync. Check progress before trying again.");
			}
		} catch {
			return "Couldn’t verify the selection. Refresh and try again.";
		} finally {
			setStarting(false);
			pending.current = false;
		}
	}

	return {packs, source, report, job, result, verified, sync: canUpload ? sync : undefined, cancel, reload, starting};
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
		<Avatar size={28} src={botAvatarUrl(bot)} icon={<RobotOutlined />} alt="" />
		<span>{bot?.name || "Discord app"}</span><small>App</small>
	</span>;
	const options = [{value: "", label: app}, ...guilds.map(server => ({
		value: server.id,
		label: <span className="ir-destination"><ServerLabel server={server} /><small>Server</small></span>,
	}))];
	if (serverId && !guilds.some(server => server.id === serverId)) {
		options.push({value: serverId, label: <span>Server {serverId}</span>});
	}
	return <h3 className="ir-title">
		{servers ? <Select aria-label="Destination" disabled={applying} value={serverId ?? ""}
			onChange={value => choose(value || undefined)} popupMatchSelectWidth={320} options={options}
			size="large" virtual={false} /> : app}
	</h3>;
}

function Inventory({mayManage, destination, botProps}: {
	mayManage: boolean; destination: Destination; botProps: BotRowProps;
}) {
	const {bot, answered, onRecheck} = botProps;
	const tokenDraft = botProps.token !== null;
	const inventory = useInventory(mayManage, destination, botProps);
	const {packs, source, report, job, result, reload, starting, verified} = inventory;
	const applying = starting || Boolean(job);
	const account = useAccount();
	const rename = mayManage && account.hasPermission(RENAME_EMOJI_PERMISSION);
	return <section className="cr-panel">
		<div className="cr-between">
			<DestinationHeading bot={bot} destination={destination} applying={applying} />
			<div className="ir-line ir-controls">
				{rename && destination.active && bot?.userId && <OtherEmojis key={destination.serverId ?? "app"}
					applicationId={bot.userId} serverId={destination.serverId} destination={destination.name}
					disabled={applying || tokenDraft || !verified} />}
				<Button disabled={applying || report === undefined} icon={<ReloadOutlined />} onClick={() => {
					onRecheck();
					reload();
				}}>Refresh</Button>
			</div>
		</div>
		<div className="ir-bar ir-source">
			{packs && packs.length > 1 && <label>Artwork source
				<select disabled={applying} value={report?.packId ?? source.id ?? packs[0].id}
					onChange={e => reload(Number(e.target.value))}>
					{packs.map(pack => <option key={pack.id} value={pack.id}>{pack.name} (#{pack.id})</option>)}
				</select>
			</label>}
			{report?.server && <span className="cr-muted">Everyone on {report.server.name} can use these emojis.</span>}
		</div>
		{mayManage && answered && !verified && report && <p role="alert">
			Couldn’t verify the destination. Refresh to check the connected bot and server.
		</p>}
		{result && <p role="status">{result}</p>}
		<InventoryContent key={`${source.serverId}/${report?.packId ?? source.id}`}
			inventory={inventory} tokenDraft={tokenDraft} name={destination.name} />
	</section>;
}

function InventoryContent({inventory, tokenDraft, name}: {
	name: string;
	inventory: ReturnType<typeof useInventory>; tokenDraft: boolean;
}) {
	const {packs, source, report, job, sync, starting, cancel} = inventory;
	const [query, setQuery] = useState("");
	const progress = useRef<HTMLSpanElement>(null);
	useEffect(() => { progress.current?.focus(); }, [job?.id]);
	const sheet = report?.sheet;
	const sheetUrl = sheet && /^spritesheet\.[a-f0-9]{40}\.png$/.test(sheet)
		? `${typeof staticRoot === "string" ? staticRoot : "/static/"}${sheet}` : undefined;
	return <>
		{job && <div className="ir-bar">
			<span role="status" ref={progress} tabIndex={-1}>
				Syncing pack {job.packId} · {job.serverId ? `Server ${job.serverName ?? job.serverId}` : "Discord app"}
				{" · "}{job.created} of {job.total} uploaded</span>
			<progress value={job.created} max={Math.max(1, job.total)} aria-label="Upload progress" />
			<button disabled={job.state === "stopping"} onClick={cancel}>
				{job.state === "stopping" ? "Stopping…" : "Stop after current icon"}
			</button>
		</div>}
		{!job && report === undefined && <Spin />}
		{report === null && (packs?.length === 0
			? <p role="status">No artwork available. Export a mod pack with item or location icons, then refresh.</p>
			: <p role="alert">{source.serverId ? "Couldn’t read server emojis. Check access and refresh."
				: "Couldn’t read the registry. Check permissions and refresh."}</p>)}
		{report?.server && !report.server.canCreate
			&& <p role="alert">The bot needs Create Expressions on {report.server.name} to add emojis.</p>}
		{sync && tokenDraft && <p role="status">
			Save or discard the bot token change before syncing icons.
		</p>}
		{report && <GraphicsThumbnails report={report}>
			<IconRegistry report={report} sheetUrl={sheetUrl} sync={sync} name={name}
				busy={starting} tokenDraft={tokenDraft} query={query} setQuery={setQuery} />
		</GraphicsThumbnails>}
	</>;
}
