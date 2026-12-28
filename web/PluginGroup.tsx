import {RightOutlined} from "@ant-design/icons";
import {useEffect, useState, type ReactNode} from "react";

interface Props {
	name: string;
	reveal?: string;
	dirty?: boolean;
	children: ReactNode;
}

/** Visibility belongs to the picker. Drafts and routing stay with the dashboard. */
export function PluginGroup({name, reveal, dirty, children}: Props) {
	const [open, setOpen] = useState(Boolean(reveal));
	// A different selection or a change to the search can reveal a closed group.
	useEffect(() => {
		if (reveal) { setOpen(true); }
	}, [reveal]);
	return <div className="cr-provider">
		<h4>
			<button type="button" className="cr-plugin-toggle" aria-expanded={open}
				aria-description={dirty ? "Unsaved change" : undefined} onClick={() => setOpen(!open)}>
				<RightOutlined aria-hidden="true" />{name}
				{dirty && !open && <span className="cr-template-dot" aria-hidden="true" title="Unsaved change" />}
			</button>
		</h4>
		{open && children}
	</div>;
}
