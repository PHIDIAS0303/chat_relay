import {Fragment, useState, type ReactNode} from "react";
import {CheckCircleOutlined} from "@ant-design/icons";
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
	extra?: ReactNode;
	saving: boolean;
	problem?: string;
	onDiscard: () => void;
	onSave: () => Promise<void>;
}

export function ChangeReview({changes, extra, saving, problem, onDiscard, onSave}: ChangeReviewProps) {
	const [open, setOpen] = useState(false);
	const count = changes.length;
	const blocked = !count || Boolean(problem);
	const summary = `${count} ${count === 1 ? "change" : "changes"}`;
	const confirm = async () => {
		if (saving || blocked) { return; }
		await onSave();
		setOpen(false);
	};
	return <div className="change-review">
		<div role="status">
			{problem && <Typography.Text type="warning">{problem}</Typography.Text>}
			{!problem && (count ? summary : <><CheckCircleOutlined /> All changes saved</>)}
		</div>
		{extra}
		<Space wrap>
			<Button disabled={saving || (!count && !problem)} onClick={onDiscard}>Discard changes</Button>
			<Button type="primary" disabled={blocked || saving} onClick={() => setOpen(true)}>Save changes</Button>
		</Space>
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
	</div>;
}
