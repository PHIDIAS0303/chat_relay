import {Fragment, useLayoutEffect, useRef, useState, type ReactNode} from "react";
import {Button, Modal, Space, Typography} from "antd";
import "./ChangeReview.css";

/** Supply display-safe values only. Storage, validation and permissions belong to the caller. */
export interface Change {
	key: string;
	group: string;
	label: string;
	before: string;
	after: string;
	detail?: ReactNode;
}

interface ChangeReviewProps {
	changes: readonly Change[];
	saving: boolean;
	problem?: string;
	/** Leads to the problem when its field is out of view. */
	problemLink?: ReactNode;
	/** Names the places with edits when some are out of view. Revert drops those too. */
	where?: string;
	onDiscard: () => void;
	onSave: () => Promise<void>;
}

export function ChangeReview({changes, saving, problem, problemLink, where, onDiscard, onSave}: ChangeReviewProps) {
	const [open, setOpen] = useState(false);
	const count = changes.length;
	const blocked = !count || Boolean(problem);
	const summary = `${count} ${count === 1 ? "change" : "changes"}`;
	const visible = Boolean(count || problem);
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
		<section className="change-review" aria-label="Unsaved changes" ref={bar}>
			<span role="status" title={summary}>
				{problem ? <Typography.Text type="warning">{problem}</Typography.Text> : pending}
			</span>
			{problem && problemLink}
			<Space>
				<Button disabled={saving} onClick={onDiscard}>Revert</Button>
				<Button type="primary" disabled={blocked || saving} onClick={() => setOpen(true)}>Apply</Button>
			</Space>
		</section>
		<Modal title={`Review ${summary}`} open={open} width={720} okText="Confirm save" cancelText="Back to editing"
			confirmLoading={saving} okButtonProps={{disabled: blocked}} cancelButtonProps={{disabled: saving}}
			onCancel={() => { if (!saving) { setOpen(false); } }} onOk={confirm}
		>
			<div className="change-review-list">
				<table>
					<thead><tr><th>Setting</th><th>Current</th><th>New</th></tr></thead>
					<tbody>{changes.map(change => <Fragment key={change.key}>
						<tr>
							<th scope="row"><small>{change.group}</small>{change.label}</th>
							<td>{change.before}</td>
							<td>{change.after}</td>
						</tr>
						{change.detail && <tr className="change-detail"><td colSpan={3}>{change.detail}</td></tr>}
					</Fragment>)}</tbody>
				</table>
			</div>
		</Modal>
	</>;
}
