import {useContext, useEffect, useRef, useState} from "react";
import {ControlContext} from "@clusterio/web_ui";
import {Modal, Spin} from "antd";
import {ApplyIconSyncRequest, IconJobRequest, PlanIconSyncRequest, type IconJob, type IconReview} from "../index.js";
import {IconDoctorRequest, type IconReport, type ReportRow} from "../lib/iconReport.js";
import {IconRegistry} from "./IconRegistry.js";
import {GraphicsThumbnails} from "./GraphicsThumbnails.js";

declare const staticRoot: string;

function summary(job: IconJob) {
	const suffix = job.created === 1 ? "" : "s";
	if (job.state === "complete") { return `Sync complete. Created ${job.created} icon${suffix}.`; }
	const reason = job.state === "cancelled" ? "Sync stopped" : "Sync failed";
	return `${reason} after ${job.created} upload${suffix}. Review again to reuse completed uploads.`;
}

function useInventory(id: number, mayManage: boolean) {
	const control = useContext(ControlContext);
	const [version, refresh] = useState(0);
	const [report, setReport] = useState<IconReport | null>();
	const [job, setJob] = useState<IconJob>();
	const [result, setResult] = useState("");
	const [starting, setStarting] = useState(false);
	const tracking = useRef<string | undefined>(undefined);

	function reload() {
		setReport(undefined);
		setResult("");
		refresh(value => value + 1);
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
				const data = await control.send(new IconDoctorRequest(id));
				if (active) { setReport(data); }
			} catch {
				if (active) { setJob(undefined); setReport(null); }
			}
		}
		void check();
		return () => { active = false; window.clearTimeout(timer); };
	}, [control, id, version, mayManage]);

	async function cancel() {
		if (!job) { return; }
		try { await control.send(new IconJobRequest(job.id)); } catch {
			setResult("Couldn’t confirm cancellation. Check progress before trying again.");
		}
	}

	const manage = mayManage && report?.counts ? {
		plan: (rows: ReportRow[]) => control.send(new PlanIconSyncRequest(id,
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
	return {report, job, result, manage, cancel, reload, starting};
}

export function IconDialog({instances, mayManage, qualityBadges, close}: {
	instances: {id: number; name: string}[]; mayManage: boolean; close(): void;
	qualityBadges: boolean;
}) {
	const [id, setId] = useState(instances[0].id);
	const {report, job, result, manage, cancel, reload, starting} = useInventory(id, mayManage);
	const applying = starting || Boolean(job);
	const progress = useRef<HTMLSpanElement>(null);
	useEffect(() => { progress.current?.focus(); }, [job?.id]);
	const sheet = report?.sheet;
	const sheetUrl = sheet && /^spritesheet\.[a-f0-9]{40}\.png$/.test(sheet)
		? `${typeof staticRoot === "string" ? staticRoot : "/static/"}${sheet}` : undefined;
	return <Modal title="Item icons" open width={880} footer={null} onCancel={close} closable={!starting}
		maskClosable={!starting} keyboard={!starting} style={{top: 24}}>
		<div className="ir-bar">
			<label>Instance<select disabled={applying} value={id}
				onChange={e => { setId(Number(e.target.value)); reload(); }}>
				{instances.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
			</select></label>
			<button disabled={applying || report === undefined} onClick={() => reload()}>Refresh</button>
		</div>
		{result && <p role="status">{result}</p>}
		{job && <div className="ir-bar">
			<span role="status" ref={progress} tabIndex={-1}>
				Syncing {instances.find(i => i.id === job.instanceId)?.name ?? job.instanceId}
				{" · "}{job.created} of {job.total} uploaded</span>
			<progress value={job.created} max={Math.max(1, job.total)} aria-label="Upload progress" />
			<button disabled={job.state === "stopping"} onClick={cancel}>
				{job.state === "stopping" ? "Stopping…" : "Stop after current icon"}
			</button>
		</div>}
		{!job && report === undefined && <Spin />}
		{report === null && <p role="alert">Couldn’t read the registry. Check permissions and refresh.</p>}
		{report && <GraphicsThumbnails report={report}>
			<IconRegistry report={report} sheetUrl={sheetUrl} manage={manage} qualityBadges={qualityBadges} />
		</GraphicsThumbnails>}
	</Modal>;
}
