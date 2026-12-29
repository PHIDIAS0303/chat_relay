import {useLayoutEffect, useRef, useState, type ReactNode} from "react";
import {Button, Modal, Space, Typography} from "antd";
import {
	ArrowRightOutlined, CloseOutlined, DatabaseOutlined, DesktopOutlined, InfoCircleOutlined,
} from "@ant-design/icons";
import "./ChangeReview.css";

/** Supply display-safe values only. Storage, validation and permissions belong to the caller. */
export interface Change {
	key: string;
	group: string;
	instanceId?: number;
	label: string;
	before: string;
	after: string;
	detail?: ReactNode;
}

interface ChangeReviewProps {
	changes: readonly Change[];
	footerNote?: ReactNode;
	saving: boolean;
	notice?: string;
	onDismiss: () => void;
	problem?: string;
	/** Leads to the problem when its field is out of view. */
	problemLink?: ReactNode;
	/** Names the places with edits when some are out of view. Revert drops those too. */
	where?: string;
	onDiscard: () => void;
	onSave: () => Promise<void>;
}

function Comparisons({changes}: {changes: readonly Change[]}) {
	// Instance names need not be unique. Preserve the first edit's order within and across groups.
	const groups = new Map<string, Change[]>();
	for (const change of changes) {
		const key = change.instanceId === undefined ? change.group : `instance:${change.instanceId}`;
		const rows = groups.get(key);
		if (rows) { rows.push(change); } else { groups.set(key, [change]); }
	}
	return <div className="change-review-list" role="region" aria-label="Changes to review" tabIndex={0}>
		{[...groups].map(([key, rows]) => {
			const {group, instanceId} = rows[0];
			const Icon = instanceId === undefined ? DatabaseOutlined : DesktopOutlined;
			return <table key={key} aria-label={group}>
				<thead><tr>
					<th scope="col"><Icon aria-hidden />{group}</th>
					<th scope="col">Current</th>
					<th scope="col">New</th>
				</tr></thead>
				<tbody>{rows.map(change => <tr key={change.key}>
					<th scope="row">
						<span className="change-scope">{group} </span>{change.label}
						{change.detail && <div className="change-detail">{change.detail}</div>}
					</th>
					<td>{change.before}</td>
					<td><div className="change-next"><ArrowRightOutlined aria-hidden />{change.after}</div></td>
				</tr>)}</tbody>
			</table>;
		})}
	</div>;
}

export function ChangeReview({
	changes, footerNote, saving, problem, problemLink, where, onDiscard, onSave, notice, onDismiss,
}: ChangeReviewProps) {
	const [open, setOpen] = useState(false);
	const count = changes.length;
	const blocked = !count || Boolean(problem);
	const summary = `${count} ${count === 1 ? "change" : "changes"}`;
	const visible = Boolean(count || problem || notice);
	const pending = where ? `Unsaved changes in ${where}` : "You have unsaved changes";
	const bar = useRef<HTMLElement>(null);
	useLayoutEffect(() => {
		const element = bar.current;
		if (!element) { return; }
		const page = element.parentElement!;
		// The browser may reveal only the caret when tabbing into a partially hidden field.
		const revealFocus = () => {
			page.querySelector(".cr-dashboard :focus-visible")?.scrollIntoView({block: "nearest"});
		};
		page.addEventListener("focusin", revealFocus);
		const observer = new ResizeObserver(() => {
			page.style.setProperty("--cr-bar-height", `${element.offsetHeight}px`);
			// The first edit can put the floating bar over the field that just changed.
			page.querySelector(".cr-dashboard :focus")?.scrollIntoView({block: "nearest"});
		});
		observer.observe(element);
		return () => {
			page.removeEventListener("focusin", revealFocus);
			observer.disconnect();
			page.style.removeProperty("--cr-bar-height");
		};
	}, [visible]);

	if (!visible) { return null; }
	const confirm = async () => {
		if (saving || blocked) { return; }
		await onSave();
		setOpen(false);
	};
	return <>
		<section className="change-review" aria-label={count || problem ? "Unsaved changes" : "Save result"} ref={bar}>
			{notice && <div className="change-notice" role="alert">
				<InfoCircleOutlined aria-hidden />
				<span>{notice}</span>
				<Button type="text" size="small" aria-label="Dismiss message"
					icon={<CloseOutlined />} onClick={onDismiss} />
			</div>}
			{(count > 0 || problem) && <div className="change-actions">
				<span role="status" title={summary}>
					{problem ? <Typography.Text type="warning">{problem}</Typography.Text> : pending}
				</span>
				{problem && problemLink}
				<Space>
					<Button disabled={saving} onClick={onDiscard}>Revert</Button>
					<Button type="primary" disabled={blocked || saving}
						onClick={() => { onDismiss(); setOpen(true); }}>Apply</Button>
				</Space>
			</div>}
		</section>
		<Modal className="change-review-dialog" title={`Review ${summary}`} open={open} width={676} centered
			destroyOnHidden okText="Confirm save" cancelText="Back to editing"
			footer={(_, {CancelBtn, OkBtn}) => <>
				{footerNote}
				<div className="change-buttons"><CancelBtn /><OkBtn /></div>
			</>}
			confirmLoading={saving} okButtonProps={{disabled: blocked}} cancelButtonProps={{disabled: saving}}
			onCancel={() => { if (!saving) { setOpen(false); } }} onOk={confirm}
		>
			<Comparisons changes={changes} />
		</Modal>
	</>;
}
