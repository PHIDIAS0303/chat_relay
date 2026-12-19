import {useContext, useEffect, useState} from "react";
import {ControlContext} from "@clusterio/web_ui";
import {Modal, Spin} from "antd";
import {ApplyIconSyncRequest, PlanIconSyncRequest, type IconReview} from "../index.js";
import {IconDoctorRequest, type IconReport, type ReportRow} from "../lib/iconReport.js";
import {IconRegistry} from "./IconRegistry.js";

declare const staticRoot: string;

export function IconDialog({instances, mayManage, close}: {
	instances: {id: number; name: string}[]; mayManage: boolean; close(): void;
}) {
	const control = useContext(ControlContext);
	const [id, setId] = useState(instances[0].id);
	const [version, refresh] = useState(0);
	const [report, setReport] = useState<IconReport | null>();
	const [applying, setApplying] = useState(false);
	const [result, setResult] = useState("");
	useEffect(() => {
		let active = true;
		control.send(new IconDoctorRequest(id)).then(data => {
			if (active) { setReport(data); }
		}).catch(() => { if (active) { setReport(null); } });
		return () => { active = false; };
	}, [control, id, version]);

	function reload(message = "") {
		setReport(undefined);
		setResult(message);
		refresh(value => value + 1);
	}
	const manage = mayManage && report?.counts ? {
		plan: (rows: ReportRow[]) => control.send(new PlanIconSyncRequest(id,
			rows.map(({category, id: prototype}) => ({category, id: prototype})))),
		apply: async (review: IconReview) => {
			setApplying(true);
			try {
				const response = await control.send(new ApplyIconSyncRequest(review.id));
				reload(`Sync complete. Created ${response.created} icons.`);
			} catch {
				reload("Sync could not be confirmed. Check the refreshed inventory before retrying.");
			} finally { setApplying(false); }
		},
	} : undefined;
	const sheet = report?.sheet;
	const sheetUrl = sheet && /^spritesheet\.[a-f0-9]{40}\.png$/.test(sheet)
		? `${typeof staticRoot === "string" ? staticRoot : "/static/"}${sheet}` : undefined;
	return <Modal title="Item icons" open width={880} footer={null} onCancel={close} closable={!applying}
		maskClosable={!applying} keyboard={!applying} style={{top: 24}}>
		<div className="ir-bar">
			<label>Instance<select disabled={applying} value={id}
				onChange={e => { setId(Number(e.target.value)); reload(); }}>
				{instances.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
			</select></label>
			<button disabled={applying || report === undefined} onClick={() => reload()}>Refresh</button>
		</div>
		{result && <p role="status">{result}</p>}
		{report === undefined && <Spin />}
		{report === null && <p role="alert">Couldn’t read the registry. Check permissions and refresh.</p>}
		{report && <IconRegistry report={report} sheetUrl={sheetUrl} manage={manage} />}
	</Modal>;
}
