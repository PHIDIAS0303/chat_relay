import {useContext, useEffect, useRef, useState} from "react";
import {ControlContext, useAccount} from "@clusterio/web_ui";
import {PictureOutlined, ReloadOutlined} from "@ant-design/icons";
import {Button, Spin, Switch} from "antd";
import {
	ApplyIconSyncRequest, IconJobRequest, IconPacksRequest, MANAGE_ICONS_PERMISSION, PackIconDoctorRequest,
	PlanIconSyncRequest,
	type IconJob, type IconReview,
} from "../index.js";
import type {IconReport, ReportRow} from "../lib/iconReport.js";
import {QUALITY_BADGES} from "../lib/settings.js";
import {IconRegistry} from "./IconRegistry.js";
import {GraphicsThumbnails} from "./GraphicsThumbnails.js";
import type {BotRowProps} from "./Bot.js";
import type {RelaySettings} from "./useRelaySettings.js";

declare const staticRoot: string;

function summary(job: IconJob) {
	const suffix = job.created === 1 ? "" : "s";
	if (job.state === "complete") { return `Sync complete. Created ${job.created} icon${suffix}.`; }
	const reason = job.state === "cancelled" ? "Sync stopped" : "Sync failed";
	return `${reason} after ${job.created} upload${suffix}. Review again to reuse completed uploads.`;
}

function useInventory(mayManage: boolean) {
	const control = useContext(ControlContext);
	const [packs, setPacks] = useState<{id: number; name: string}[]>();
	const [source, refresh] = useState<{id?: number}>({});
	const [report, setReport] = useState<IconReport | null>();
	const [job, setJob] = useState<IconJob>();
	const [result, setResult] = useState("");
	const [starting, setStarting] = useState(false);
	const tracking = useRef<string | undefined>(undefined);

	function reload(id = report?.packId ?? source.id) {
		setReport(undefined);
		setResult("");
		refresh({id});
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
				const data = await control.send(new PackIconDoctorRequest(pack.id));
				if (data.packId !== pack.id) { throw new Error("Artwork source changed"); }
				if (active) { setReport(data); }
			} catch {
				if (active) { setJob(undefined); setReport(null); }
			}
		}
		void check();
		return () => { active = false; window.clearTimeout(timer); };
	}, [control, source, mayManage]);

	async function cancel() {
		if (!job) { return; }
		try { await control.send(new IconJobRequest(job.id)); } catch {
			setResult("Couldn’t confirm cancellation. Check progress before trying again.");
		}
	}

	const packId = report?.packId;
	const manage = mayManage && report?.counts && typeof packId === "number" ? {
		plan: (rows: ReportRow[]) => control.send(new PlanIconSyncRequest({packId},
			rows.map(({category, id: prototype, quality}) => ({category, id: prototype, quality})))),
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

export function EmojiTab({botProps, settings, canAskBot}: {
	botProps: BotRowProps; settings: RelaySettings; canAskBot: boolean;
}) {
	const account = useAccount();
	const read = canAskBot && account.hasPermission("core.mod_pack.list");
	const mayManage = botProps.mayWrite && Boolean(account.hasPermission(MANAGE_ICONS_PERMISSION));
	const qualityBadges = settings.get(null, QUALITY_BADGES) === true;
	return <div className="cr-dashboard">
		<section className="cr-panel cr-emoji-options">
			<div>
				<h3><PictureOutlined />Bot emojis</h3>
				<span className="cr-muted">
					All games using {botProps.bot?.name || "this bot"} share its emoji slots.
				</span>
			</div>
			<div>
				<div className="cr-notice">
					<label htmlFor={QUALITY_BADGES}>Show quality badges</label>
					<Switch id={QUALITY_BADGES} aria-label="Show quality badges" checked={qualityBadges}
						disabled={!botProps.mayWrite} onChange={value => settings.set(null, QUALITY_BADGES, value)} />
				</div>
				<span className="cr-muted">Mark the item’s quality, such as Legendary, on its synced emoji.</span>
			</div>
		</section>
		{read ? <Inventory key={botProps.bot?.userId}
			mayManage={mayManage} tokenDraft={botProps.token !== null} qualityBadges={qualityBadges} />
			: <p className="cr-muted">Viewing emojis requires access to mod packs and Discord channel checks.</p>}
	</div>;
}

function Inventory({mayManage, tokenDraft, qualityBadges}: {
	mayManage: boolean; tokenDraft: boolean; qualityBadges: boolean;
}) {
	const {packs, source, report, job, result, manage, cancel, reload, starting} = useInventory(mayManage);
	const applying = starting || Boolean(job);
	const progress = useRef<HTMLSpanElement>(null);
	useEffect(() => { progress.current?.focus(); }, [job?.id]);
	const sheet = report?.sheet;
	const sheetUrl = sheet && /^spritesheet\.[a-f0-9]{40}\.png$/.test(sheet)
		? `${typeof staticRoot === "string" ? staticRoot : "/static/"}${sheet}` : undefined;
	return <section className="cr-panel">
		<div className="cr-between">
			<h3>Item icons</h3>
			{packs && packs.length > 1 && <div className="ir-bar ir-source">
				<label>Artwork source<select disabled={applying} value={report?.packId ?? source.id ?? packs[0].id}
					onChange={e => reload(Number(e.target.value))}>
					{packs.map(pack => <option key={pack.id} value={pack.id}>{pack.name} (#{pack.id})</option>)}
				</select></label>
			</div>}
			<Button disabled={applying || report === undefined} icon={<ReloadOutlined />}
				onClick={() => reload()}>Refresh</Button>
		</div>
		{result && <p role="status">{result}</p>}
		{job && <div className="ir-bar">
			<span role="status" ref={progress} tabIndex={-1}>
				Syncing pack {job.packId}
				{" · "}{job.created} of {job.total} uploaded</span>
			<progress value={job.created} max={Math.max(1, job.total)} aria-label="Upload progress" />
			<button disabled={job.state === "stopping"} onClick={cancel}>
				{job.state === "stopping" ? "Stopping…" : "Stop after current icon"}
			</button>
		</div>}
		{!job && report === undefined && <Spin />}
		{report === null && (packs?.length === 0
			? <p role="status">No artwork available. Export a mod pack with item or location icons, then refresh.</p>
			: <p role="alert">Couldn’t read the registry. Check permissions and refresh.</p>)}
		{manage && tokenDraft && <p role="status">
			Save or discard the bot token change before reviewing or syncing icons.
		</p>}
		{report && <GraphicsThumbnails report={report}>
			<IconRegistry report={report} sheetUrl={sheetUrl} manage={manage} qualityBadges={qualityBadges}
				tokenDraft={tokenDraft} />
		</GraphicsThumbnails>}
	</section>;
}
