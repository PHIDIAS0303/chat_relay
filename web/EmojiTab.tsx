import {useContext, useEffect, useRef, useState} from "react";
import {ControlContext, useAccount} from "@clusterio/web_ui";
import {PictureOutlined, ReloadOutlined} from "@ant-design/icons";
import {Button, Spin} from "antd";
import {
	ApplyIconSyncRequest, IconJobRequest, IconPacksRequest, MANAGE_ICONS_PERMISSION, PackIconDoctorRequest,
	PlanIconSyncRequest, SERVER_EMOJI_PERMISSION,
	type IconJob, type IconReview,
} from "../index.js";
import type {IconReport, ReportRow} from "../lib/iconReport.js";
import {ALL_SERVERS, useLookups} from "./DiscordLookupContext.js";
import {useLookup} from "./SelectById.js";
import {IconRegistry} from "./IconRegistry.js";
import {GraphicsThumbnails} from "./GraphicsThumbnails.js";
import type {BotRowProps} from "./Bot.js";

declare const staticRoot: string;

function summary(job: IconJob) {
	const destination = job.serverId ? `Server ${job.serverName ?? job.serverId}` : "Discord app";
	const suffix = job.created === 1 ? "" : "s";
	if (job.state === "complete") { return `${destination} · Sync complete. Created ${job.created} icon${suffix}.`; }
	const reason = job.state === "cancelled" ? "Sync stopped" : "Sync failed";
	return `${destination} · ${reason} after ${job.created} upload${suffix}. Review again to reuse completed uploads.`;
}

function useInventory(mayManage: boolean, mayUseServers: boolean) {
	const control = useContext(ControlContext);
	const [packs, setPacks] = useState<{id: number; name: string}[]>();
	const [source, refresh] = useState<{id?: number; serverId?: string}>({});
	const [report, setReport] = useState<IconReport | null>();
	const [job, setJob] = useState<IconJob>();
	const [result, setResult] = useState("");
	const [starting, setStarting] = useState(false);
	const tracking = useRef<string | undefined>(undefined);

	function reload(id = report?.packId ?? source.id, destination = source.serverId) {
		setReport(undefined);
		setResult("");
		refresh({id, serverId: destination || undefined});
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
					if ((!latest.serverId || mayUseServers)
						&& (source.id !== latest.packId || source.serverId !== latest.serverId)) {
						refresh({id: latest.packId, serverId: latest.serverId});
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
	}, [control, source, mayManage, mayUseServers]);

	async function cancel() {
		if (!job) { return; }
		try { await control.send(new IconJobRequest(job.id)); } catch {
			setResult("Couldn’t confirm cancellation. Check progress before trying again.");
		}
	}

	const packId = report?.packId;
	const canUpload = mayManage && report?.counts && (!report.server || report.server.canCreate);
	const manage = canUpload && typeof packId === "number" ? {
		plan: (rows: ReportRow[]) => control.send(new PlanIconSyncRequest({packId},
			rows.map(({category, id: prototype, quality}) => ({category, id: prototype, quality})), source.serverId)),
		apply: async (review: IconReview) => {
			tracking.current = review.id;
			setStarting(true);
			try {
				await control.send(new ApplyIconSyncRequest(review.id));
				reload();
			} catch {
				reload();
				setResult("Couldn’t confirm the sync. Check progress before trying again.");
			} finally { setStarting(false); }
		},
	} : undefined;
	return {packs, source, report, job, result, manage, cancel, reload, starting};
}

export function EmojiTab({botProps, canAskBot}: {botProps: BotRowProps; canAskBot: boolean}) {
	const account = useAccount();
	const read = canAskBot && account.hasPermission("core.mod_pack.list");
	const mayManage = botProps.mayWrite && Boolean(account.hasPermission(MANAGE_ICONS_PERMISSION));
	const mayUseServers = mayManage && Boolean(account.hasPermission(SERVER_EMOJI_PERMISSION));
	return <div className="cr-dashboard">
		{read ? <Inventory key={`${botProps.bot?.userId}/${mayUseServers}`} bot={botProps.bot?.name || "this bot"}
			mayManage={mayManage} tokenDraft={botProps.token !== null} mayUseServers={mayUseServers} />
			: <p className="cr-muted">Viewing emojis requires access to mod packs and Discord channel checks.</p>}
	</div>;
}

function Destination({bot, target, applying, change}: {
	bot: string; target?: string; applying: boolean; change(value: string): void;
}) {
	const list = useLookup(useLookups().servers, ALL_SERVERS);
	const guilds = list?.state === "answered" && list.result.listed ? list.result.servers : [];
	return <label>Destination
		<select aria-label="Destination" disabled={applying} value={target ?? ""}
			onChange={e => change(e.target.value)}>
			<option value="">App · {bot}</option>
			{guilds.map(g => <option key={g.id} value={g.id}>Server · {g.name}</option>)}
			{target && !guilds.some(g => g.id === target) && <option value={target}>Server · {target}</option>}
			{!guilds.length && !target && <option disabled>Servers unavailable</option>}
		</select>
	</label>;
}

function Inventory({mayManage, tokenDraft, mayUseServers, bot}: {
	mayManage: boolean; tokenDraft: boolean; mayUseServers: boolean; bot: string;
}) {
	const inventory = useInventory(mayManage, mayUseServers);
	const {packs, source, report, job, result, reload, starting} = inventory;
	const {servers} = useLookups();
	const applying = starting || Boolean(job);
	const target = job ? job.serverId : source.serverId;
	return <section className="cr-panel">
		<div className="cr-between">
			<h3><PictureOutlined />Item icons</h3>
			<Button disabled={applying || report === undefined} icon={<ReloadOutlined />} onClick={() => {
				if (mayUseServers) { void servers.refresh(ALL_SERVERS); }
				reload();
			}}>Refresh</Button>
		</div>
		<div className="ir-bar ir-source">
			{mayUseServers && <Destination bot={bot} target={target} applying={applying}
				change={id => reload(undefined, id)} />}
			{packs && packs.length > 1 && <label>Artwork source
				<select disabled={applying} value={report?.packId ?? source.id ?? packs[0].id}
					onChange={e => reload(Number(e.target.value))}>
					{packs.map(pack => <option key={pack.id} value={pack.id}>{pack.name} (#{pack.id})</option>)}
				</select>
			</label>}
			{!target && <span className="cr-muted">All games using {bot} share its app emoji slots.</span>}
			{report?.server && <span className="cr-muted">
				Everyone on {report.server.name} can use these server emojis.
			</span>}
		</div>
		{result && <p role="status">{result}</p>}
		<InventoryContent inventory={inventory} tokenDraft={tokenDraft} />
	</section>;
}

function InventoryContent({inventory, tokenDraft}: {
	inventory: ReturnType<typeof useInventory>; tokenDraft: boolean;
}) {
	const {packs, source, report, job, manage, cancel} = inventory;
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
		{manage && tokenDraft && <p role="status">
			Save or discard the bot token change before reviewing or syncing icons.
		</p>}
		{report && <GraphicsThumbnails report={report}>
			<IconRegistry report={report} sheetUrl={sheetUrl} manage={manage} tokenDraft={tokenDraft} />
		</GraphicsThumbnails>}
	</>;
}
